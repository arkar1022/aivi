import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma, prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { checkBudget } from "../../../../../../lib/budget";
import { CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS, getConcurrentPipelineStatus } from "../../../../../../lib/rateLimit";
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
  subClipIds: z.array(z.string()).optional(),
  fallbackOnly: z.boolean().optional(),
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
  const concurrency = await getConcurrentPipelineStatus(prisma, access.project.userId);
  if (!concurrency.allowed) {
    return NextResponse.json({
      error: "RATE_LIMITED",
      reason: "concurrent_pipelines",
      ...concurrency,
      retryAfterSeconds: CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS,
      message: `StoryReel's generation limit is ${concurrency.limit} active projects. ${concurrency.activePipelines} currently have generation work in progress. This is an app concurrency limit, not an OpenAI image-credit or token limit.`,
    }, { status: 429 });
  }

  const scenes = await prisma.scene.findMany({
    where: {
      projectId,
      ...(parsed.data.ids ? { id: { in: parsed.data.ids } } : {}),
    },
    orderBy: { index: "asc" },
    include: { subClips: { orderBy: { order: "asc" } } },
  });

  const stages = parsed.data.stages;
  if (parsed.data.fallbackOnly && (stages.length !== 1 || stages[0] !== "clip")) {
    return NextResponse.json({ error: "VALIDATION_ERROR" }, { status: 400 });
  }
  const force = (parsed.data.force ?? false) || parsed.data.fallbackOnly === true;
  const allowedSubClipIds = parsed.data.subClipIds ? new Set(parsed.data.subClipIds) : null;
  let fallbackIds: Set<string> | null = null;
  if (parsed.data.fallbackOnly) {
    const selectedIds = scenes.flatMap((scene) => scene.subClips.map((subClip) => subClip.selectedClipId).filter((id): id is string => id !== null));
    const fallbackAssets = await prisma.asset.findMany({
      where: { id: { in: selectedIds }, projectId, kind: "CLIP", source: "FALLBACK" },
      select: { id: true, subClipId: true },
    });
    const fallbackAssetIds = new Set(fallbackAssets.map((asset) => asset.id));
    fallbackIds = new Set(scenes.flatMap((scene) => scene.subClips
      .filter((subClip) => subClip.selectedClipId && fallbackAssetIds.has(subClip.selectedClipId))
      .map((subClip) => subClip.id)));
  }
  // A fallbackOnly run that finds no fallback sub-clips queues nothing, so it
  // must not wipe the user's saved timeline.
  if (force && (!parsed.data.fallbackOnly || (fallbackIds && fallbackIds.size > 0))) {
    await prisma.project.update({ where: { id: projectId }, data: { edl: Prisma.DbNull } });
  }
  const sceneImageQueue = stages.includes("image") ? getSceneImageQueue() : undefined;
  const videoQueue = stages.includes("clip") ? getVideoQueue() : undefined;
  const ttsQueue = stages.includes("audio") ? getTtsQueue() : undefined;

  const jobsPerScene = await Promise.all(
    scenes.map(async (scene) => {
      const sceneJobs = [];

      if (sceneImageQueue) {
        if (!allowedSubClipIds || scene.subClips.some((subClip) => allowedSubClipIds.has(subClip.id) && subClip.imageSource === "SCENE_IMAGE")) {
        const idempotencyKey = createHash("sha256")
          .update(force ? `SCENE_IMAGE:${scene.id}:${randomUUID()}` : `SCENE_IMAGE:${scene.id}`)
          .digest("hex");

        const existing = force ? null : await prisma.job.findUnique({ where: { idempotencyKey } });
        if (existing) {
          sceneJobs.push(existing);
        } else {
          await prisma.scene.update({
            where: { id: scene.id },
            data: force
              ? { imageStatus: "QUEUED", clipStatus: "STALE" }
              : { imageStatus: "QUEUED" },
          });
          if (force) await prisma.sceneSubClip.updateMany({ where: { sceneId: scene.id, imageSource: "SCENE_IMAGE" }, data: { clipStatus: "STALE", selectedClipId: null } });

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

          await sceneImageQueue.add("scene-image-job", { jobId, projectId, sceneId: scene.id, forceRegenerate: force || undefined });
          sceneJobs.push(job);
        }
        }
        for (const subClip of scene.subClips) {
          if (subClip.imageSource !== "FRESH") continue;
          if (allowedSubClipIds && !allowedSubClipIds.has(subClip.id)) continue;
          const subKey = createHash("sha256")
            .update(force ? `SCENE_IMAGE:${subClip.id}:${randomUUID()}` : `SCENE_IMAGE:${subClip.id}`)
            .digest("hex");
          const prior = force ? null : await prisma.job.findUnique({ where: { idempotencyKey: subKey } });
          if (prior) {
            sceneJobs.push(prior);
            continue;
          }
          await prisma.sceneSubClip.update({ where: { id: subClip.id }, data: { imageStatus: "QUEUED", ...(force ? { clipStatus: "STALE", selectedClipId: null } : {}) } });
          const jobId = randomUUID();
          const job = await prisma.job.create({
            data: { id: jobId, projectId, sceneId: scene.id, subClipId: subClip.id, type: "SCENE_IMAGE", status: "QUEUED", maxAttempts: 4, idempotencyKey: subKey },
          });
          await sceneImageQueue.add("scene-image-job", { jobId, projectId, sceneId: scene.id, subClipId: subClip.id, forceRegenerate: force || undefined });
          sceneJobs.push(job);
        }
      }

      if (videoQueue) {
        for (const subClip of scene.subClips) {
          if (allowedSubClipIds && !allowedSubClipIds.has(subClip.id)) continue;
          if (fallbackIds && !fallbackIds.has(subClip.id)) continue;
          const idempotencyKey = createHash("sha256")
          .update(force ? `VIDEO_CLIP:${subClip.id}:${randomUUID()}` : `VIDEO_CLIP:${subClip.id}`)
          .digest("hex");

          const existing = force ? null : await prisma.job.findUnique({ where: { idempotencyKey } });
          if (existing) {
            sceneJobs.push(existing);
          } else {
            await prisma.sceneSubClip.update({
            where: { id: subClip.id },
            data: { clipStatus: "QUEUED" },
            });

            const jobId = randomUUID();
            const job = await prisma.job.create({
            data: {
              id: jobId,
              projectId,
              sceneId: scene.id,
              subClipId: subClip.id,
              type: "VIDEO_CLIP",
              status: "QUEUED",
              maxAttempts: 4,
              idempotencyKey,
            },
            });

            await videoQueue.add("video-job", { jobId, projectId, sceneId: scene.id, subClipId: subClip.id, forceRegenerate: force || undefined });
            sceneJobs.push(job);
          }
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
          await prisma.scene.update({
            where: { id: scene.id },
            data: { audioStatus: "QUEUED" },
          });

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

  return NextResponse.json({ jobs, queuedCount: jobs.length }, { status: 202 });
}
