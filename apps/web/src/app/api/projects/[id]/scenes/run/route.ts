import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { checkBudget } from "../../../../../../lib/budget";
import { checkConcurrentPipelines } from "../../../../../../lib/rateLimit";
import { getSceneImageQueue, getTtsQueue, getVideoQueue } from "../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/scenes/run (ARCHITECTURE.md §11 "enqueue
 * SCENE_IMAGE"/"VIDEO_CLIP"/"TTS"; this task's Goal: `{ stages:
 * ["image","clip","audio"], ids?: string[], force?: boolean }`). `stages` is
 * a literal-union array per §11's spec -- an unsupported stage value still
 * 400s VALIDATION_ERROR, not a silent no-op. Same shape as
 * `characters/generate/route.ts`:
 * `requireProjectOwner`, all-or-selected `Scene` rows, one `Job` + enqueue
 * per scene per requested stage, idempotency key scoped per-scene
 * (`SCENE_IMAGE:${sceneId}` / `TTS:${sceneId}`) so scenes can be (re-)run
 * independently of one another (the processor's own inputHash dedupe then
 * decides whether a re-run actually spends a provider call). Enqueues onto
 * the `scene-image`/`tts` BullMQ queues (apps/worker/src/queues.ts
 * `QUEUE_NAMES`, already named since M1) via `queueClient.ts`'s
 * `getSceneImageQueue()`/`getTtsQueue()` singletons (same shape as
 * `getStoryQueue()`), never a fresh `Queue`/connection per request.
 *
 * Each selected scene's `imageStatus`/`audioStatus` is set to `"QUEUED"`
 * before the Job row + enqueue (brief's Change line), so a client polling
 * the project state sees the queued state immediately rather than racing
 * the worker's own first `"RUNNING"` JobEvent.
 *
 * `force: true` mirrors the image stage's dedicated
 * `scenes/[sid]/image/retry/route.ts` precedent for the `"audio"` stage
 * (no dedicated audio retry route exists yet, so `scenes/run` itself carries
 * the force flag): the per-scene idempotency key gets a fresh `randomUUID()`
 * suffix so the call is never deduped against a prior Job, and the enqueued
 * payload carries `forceRegenerate: true` so `ttsFitCheck.ts`'s own
 * inputHash dedupe is skipped too -- a forced re-run always produces new
 * audio. M5 Task 3 adds the `"clip"` stage with the exact same force-suffix
 * precedent (`videoClip.ts`'s own inputHash dedupe skipped the same way).
 * This only affects the `"audio"`/`"clip"` stages per this/that task's
 * scope; the `"image"` stage keeps its existing (force-less) behavior
 * unchanged.
 */
const bodySchema = z.object({
  stages: z.array(z.union([z.literal("image"), z.literal("clip"), z.literal("audio")])),
  ids: z.array(z.string()).optional(),
  force: z.boolean().optional(),
});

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

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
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

  const scenes = await prisma.scene.findMany({
    where: {
      projectId,
      ...(parsed.data.ids ? { id: { in: parsed.data.ids } } : {}),
    },
    orderBy: { index: "asc" },
  });

  const stages = parsed.data.stages;
  const force = parsed.data.force ?? false;
  const sceneImageQueue = stages.includes("image") ? getSceneImageQueue() : undefined;
  const videoQueue = stages.includes("clip") ? getVideoQueue() : undefined;
  const ttsQueue = stages.includes("audio") ? getTtsQueue() : undefined;

  const jobsPerScene = await Promise.all(
    scenes.map(async (scene) => {
      const sceneJobs = [];

      if (sceneImageQueue) {
        const idempotencyKey = createHash("sha256").update(`SCENE_IMAGE:${scene.id}`).digest("hex");

        const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
        if (existing) {
          sceneJobs.push(existing);
        } else {
          await prisma.scene.update({ where: { id: scene.id }, data: { imageStatus: "QUEUED" } });

          const jobId = randomUUID();
          const job = await prisma.job.create({
            data: {
              id: jobId,
              projectId,
              sceneId: scene.id,
              type: "SCENE_IMAGE",
              status: "QUEUED",
              maxAttempts: 4,
              idempotencyKey,
            },
          });

          await sceneImageQueue.add("scene-image-job", { jobId, projectId, sceneId: scene.id });
          sceneJobs.push(job);
        }
      }

      if (videoQueue) {
        const idempotencyKey = createHash("sha256")
          .update(force ? `VIDEO_CLIP:${scene.id}:${randomUUID()}` : `VIDEO_CLIP:${scene.id}`)
          .digest("hex");

        const existing = force ? null : await prisma.job.findUnique({ where: { idempotencyKey } });
        if (existing) {
          sceneJobs.push(existing);
        } else {
          await prisma.scene.update({ where: { id: scene.id }, data: { clipStatus: "QUEUED" } });

          const jobId = randomUUID();
          const job = await prisma.job.create({
            data: {
              id: jobId,
              projectId,
              sceneId: scene.id,
              type: "VIDEO_CLIP",
              status: "QUEUED",
              maxAttempts: 4,
              idempotencyKey,
            },
          });

          await videoQueue.add("video-job", { jobId, projectId, sceneId: scene.id, forceRegenerate: force || undefined });
          sceneJobs.push(job);
        }
      }

      if (ttsQueue) {
        const idempotencyKey = createHash("sha256")
          .update(force ? `TTS:${scene.id}:${randomUUID()}` : `TTS:${scene.id}`)
          .digest("hex");

        const existing = force ? null : await prisma.job.findUnique({ where: { idempotencyKey } });
        if (existing) {
          sceneJobs.push(existing);
        } else {
          await prisma.scene.update({ where: { id: scene.id }, data: { audioStatus: "QUEUED" } });

          const jobId = randomUUID();
          const job = await prisma.job.create({
            data: {
              id: jobId,
              projectId,
              sceneId: scene.id,
              type: "TTS",
              status: "QUEUED",
              maxAttempts: 4,
              idempotencyKey,
            },
          });

          await ttsQueue.add("tts-job", { jobId, projectId, sceneId: scene.id, forceRegenerate: force || undefined });
          sceneJobs.push(job);
        }
      }

      return sceneJobs;
    }),
  );

  const jobs = jobsPerScene.flat();

  return NextResponse.json({ jobs }, { status: 202 });
}
