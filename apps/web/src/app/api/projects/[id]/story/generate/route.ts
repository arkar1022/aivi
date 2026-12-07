import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { checkBudget } from "../../../../../../lib/budget";
import { checkConcurrentPipelines } from "../../../../../../lib/rateLimit";
import { getStoryQueue } from "../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/story:generate (ARCHITECTURE.md §11 "enqueue
 * STORY_PLAN"). Stands in for the real STORY_PLAN LLM call until M2 — it
 * enqueues onto Task 4's `story` BullMQ queue with the exact payload shape
 * `apps/worker/src/processors/mockStoryPlan.ts`'s
 * `mockStoryPlanPayloadSchema` expects: `{ jobId, projectId }`.
 *
 * Note on the file path: the Files-allowed list for this task spells the
 * route as nested `story/generate` segments rather than ARCHITECTURE.md
 * §11's literal `story:generate` single segment (a colon in a directory
 * name is non-portable). Built to the Files-allowed path as the more
 * specific, more recent instruction.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const budget = await checkBudget(prisma, projectId);
  if (!budget.withinBudget) {
    return NextResponse.json(
      { error: "BUDGET_EXCEEDED", spentUsd: budget.spentUsd, capUsd: budget.capUsd },
      { status: 402 },
    );
  }

  // Task 2 (M8 Hardening) rate-limit gate: concurrent pipelines, right after
  // Task 1's budget gate above (this task's own ordering choice: budget
  // first, concurrent-pipelines second; consistent across all four routes).
  const withinConcurrencyLimit = await checkConcurrentPipelines(prisma, access.project.userId);
  if (!withinConcurrencyLimit) {
    return NextResponse.json({ error: "RATE_LIMITED", reason: "concurrent_pipelines" }, { status: 429 });
  }

  const idempotencyKey = createHash("sha256").update(`STORY_PLAN:${projectId}`).digest("hex");

  const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
  if (existing) {
    return NextResponse.json({ job: existing }, { status: 200 });
  }

  const jobId = randomUUID();
  const job = await prisma.job.create({
    data: {
      id: jobId,
      projectId,
      type: "STORY_PLAN",
      status: "QUEUED",
      maxAttempts: 3,
      idempotencyKey,
    },
  });

  const queue = getStoryQueue();
  await queue.add("story-job", { jobId, projectId, type: "STORY_PLAN" });

  return NextResponse.json({ job }, { status: 202 });
}
