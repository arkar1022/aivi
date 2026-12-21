import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { checkBudget } from "../../../../../../lib/budget";
import { CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS, getConcurrentPipelineStatus } from "../../../../../../lib/rateLimit";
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
  const concurrency = await getConcurrentPipelineStatus(prisma, access.project.userId);
  if (!concurrency.allowed) {
    return NextResponse.json({
      error: "RATE_LIMITED", reason: "concurrent_pipelines", ...concurrency,
      retryAfterSeconds: CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS,
      message: `StoryReel's generation limit is ${concurrency.limit} active projects. ${concurrency.activePipelines} currently have generation work in progress. This is an app concurrency limit, not an OpenAI token limit.`,
    }, { status: 429 });
  }

  const baseIdempotencyKey = createHash("sha256").update(`STORY_PLAN:${projectId}`).digest("hex");
  const active = await prisma.job.findFirst({
    where: { projectId, type: "STORY_PLAN", status: { in: ["QUEUED", "RUNNING"] } },
    orderBy: { startedAt: "desc" },
  });
  if (active) {
    return NextResponse.json({ job: active }, { status: 200 });
  }

  const existing = await prisma.job.findUnique({ where: { idempotencyKey: baseIdempotencyKey } });
  const succeeded = existing?.status === "SUCCEEDED" ? existing : await prisma.job.findFirst({
    where: { projectId, type: "STORY_PLAN", status: "SUCCEEDED" },
    orderBy: { finishedAt: "desc" },
  });
  if (succeeded) {
    return NextResponse.json({ job: succeeded }, { status: 200 });
  }
  const idempotencyKey = existing ? `${baseIdempotencyKey}:retry:${randomUUID()}` : baseIdempotencyKey;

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
  await queue.add("story-job", { jobId, projectId, type: "STORY_PLAN" }, { jobId });

  return NextResponse.json({ job }, { status: 202 });
}
