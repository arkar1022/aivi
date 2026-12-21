import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { scriptStyleSchema } from "@storyreel/core";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { checkBudget } from "../../../../../../lib/budget";
import { CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS, getConcurrentPipelineStatus } from "../../../../../../lib/rateLimit";
import { getStoryQueue } from "../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

const bodySchema = z.object({ force: z.boolean().optional(), tone: scriptStyleSchema.optional() }).default({});

/**
 * POST /api/projects/:id/scenes/generate (ARCHITECTURE.md §11 "enqueue
 * SCENE_SCRIPT"). Same shape as `story/generate/route.ts`: idempotency key,
 * `requireProjectOwner`, `getStoryQueue` -- enqueues onto the same `story`
 * BullMQ queue apps/worker/src/index.ts already dispatches by `type`.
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

  const parsedBody = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsedBody.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsedBody.error.issues }, { status: 400 });
  }
  const force = parsedBody.data.force ?? false;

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

  const active = await prisma.job.findFirst({
    where: { projectId, type: "SCENE_SCRIPT", status: { in: ["QUEUED", "RUNNING"] } },
    orderBy: { startedAt: "desc" },
  });
  if (active) return NextResponse.json({ job: active }, { status: 200 });

  const baseIdempotencyKey = createHash("sha256").update(`SCENE_SCRIPT:${projectId}`).digest("hex");
  const existing = force ? null : await prisma.job.findUnique({ where: { idempotencyKey: baseIdempotencyKey } });
  const succeeded = existing?.status === "SUCCEEDED" ? existing : !force ? await prisma.job.findFirst({
    where: { projectId, type: "SCENE_SCRIPT", status: "SUCCEEDED" },
    orderBy: { finishedAt: "desc" },
  }) : null;
  if (succeeded) {
    return NextResponse.json({ job: succeeded }, { status: 200 });
  }

  if (parsedBody.data.tone) {
    await prisma.project.update({ where: { id: projectId }, data: { tone: parsedBody.data.tone } });
  }
  const idempotencyKey = force
    ? createHash("sha256").update(`SCENE_SCRIPT:${projectId}:${randomUUID()}`).digest("hex")
    : existing
      ? `${baseIdempotencyKey}:retry:${randomUUID()}`
      : baseIdempotencyKey;

  const jobId = randomUUID();
  const job = await prisma.job.create({
    data: {
      id: jobId,
      projectId,
      type: "SCENE_SCRIPT",
      status: "QUEUED",
      maxAttempts: 3,
      idempotencyKey,
    },
  });

  if (force) {
    await prisma.project.update({ where: { id: projectId }, data: { status: "GENERATING" } });
  }
  const queue = getStoryQueue();
  await queue.add("story-job", { jobId, projectId, type: "SCENE_SCRIPT", forceRegenerate: force || undefined }, { jobId });

  return NextResponse.json({ job }, { status: 202 });
}
