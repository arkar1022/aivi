import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../auth";
import { checkBudget } from "../../../../../../../../lib/budget";
import { CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS, getConcurrentPipelineStatus } from "../../../../../../../../lib/rateLimit";
import { getTtsQueue } from "../../../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/scenes/:sid/audio/retry (ARCHITECTURE.md §11
 * `{ editVoiceover? }`; mirrors `image/retry/route.ts`'s own shape, swapped
 * to the `audio` slot per task-05's brief: `editVoiceover` -> `TTS` Job on
 * `getTtsQueue()`).
 * `requireProjectOwner` runs against the route's own `:id`, then the
 * `Scene` lookup is scoped to that same project id (`sid` from another
 * project 404s), matching `scenes/[sid]/route.ts`'s PATCH and the image
 * routes.
 *
 * When `editVoiceover` is present, `Scene.voiceover` is updated before
 * re-enqueueing so the next `processTtsFitCheck` run builds its synthesis
 * from the edited text. Like `image/retry/route.ts`, the idempotency key is
 * a fresh `randomUUID()` per call so this retry is NEVER deduped against a
 * prior Job, and the enqueued payload carries `forceRegenerate: true` so
 * `ttsFitCheck.ts`'s own inputHash dedupe is skipped on this path too.
 * Enqueues via `queueClient.ts`'s `getTtsQueue()` singleton (task-04), never
 * a fresh `Queue`/connection per request.
 */
const bodySchema = z.object({
  editVoiceover: z.string().optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; sid: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, sid: sceneId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const scene = await prisma.scene.findUnique({ where: { id: sceneId, projectId } });
  if (!scene) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  // M8 Hardening fix: a retry is as much a job-creation route as
  // scenes/run/route.ts, so it gets the same budget-first,
  // concurrent-pipelines-second gate, in the same order, before any Job is
  // created.
  const budget = await checkBudget(prisma, projectId);
  if (!budget.withinBudget) {
    return NextResponse.json(
      { error: "BUDGET_EXCEEDED", spentUsd: budget.spentUsd, capUsd: budget.capUsd },
      { status: 402 },
    );
  }

  const concurrency = await getConcurrentPipelineStatus(prisma, access.project.userId);
  if (!concurrency.allowed) {
    return NextResponse.json({
      error: "RATE_LIMITED", reason: "concurrent_pipelines", ...concurrency,
      retryAfterSeconds: CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS,
      message: `StoryReel's generation limit is ${concurrency.limit} active projects. ${concurrency.activePipelines} currently have generation work in progress. This is an app concurrency limit, not an audio-credit limit.`,
    }, { status: 429 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  if (parsed.data.editVoiceover !== undefined) {
    await prisma.scene.update({ where: { id: sceneId }, data: { voiceover: parsed.data.editVoiceover } });
  }

  await prisma.scene.update({ where: { id: sceneId }, data: { audioStatus: "QUEUED" } });

  const idempotencyKey = createHash("sha256")
    .update(`TTS:${sceneId}:${randomUUID()}`)
    .digest("hex");

  const jobId = randomUUID();
  const job = await prisma.job.create({
    data: {
      id: jobId,
      projectId,
      sceneId,
      type: "TTS",
      status: "QUEUED",
      maxAttempts: 4,
      idempotencyKey,
    },
  });

  const queue = getTtsQueue();
  await queue.add("tts-job", { jobId, projectId, sceneId, forceRegenerate: true });

  return NextResponse.json({ job }, { status: 202 });
}
