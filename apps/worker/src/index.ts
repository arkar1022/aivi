import { Queue, Worker } from "bullmq";
import { createHash, randomUUID } from "node:crypto";
import {
  FallbackLLMProvider,
  GeminiLLMProvider,
  HF_VIDEO_QUOTA_MINIMUM_SECONDS,
  MockLLMProvider,
  OpenAILLMProvider,
  decrypt,
  type LLMProvider,
} from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { QUEUE_NAMES, createConnection, type QueueName } from "./queues";
import { RedisPublisher } from "./lib/redisPubSub";
import { storyPlanPayloadSchema, processStoryPlan } from "./processors/storyPlan";
import { sceneScriptPayloadSchema, processSceneScript } from "./processors/sceneScript";
import { musicCuePayloadSchema, processMusicCue } from "./processors/musicCue";
import { characterImagePayloadSchema, processCharacterImage } from "./processors/characterImage";
import { objectImagePayloadSchema, processObjectImage } from "./processors/objectImage";
import { sceneImagePayloadSchema, processSceneImage } from "./processors/sceneImage";
import { ttsFitCheckPayloadSchema, processTtsFitCheck } from "./processors/ttsFitCheck";
import { videoClipPayloadSchema, processVideoClip } from "./processors/videoClip";
import { renderPayloadSchema, processRender } from "./processors/render";
import { zipPayloadSchema, processZip } from "./processors/zip";
import { runHealthCheck } from "./lib/credentialHealthCheck";
import { logger } from "./lib/logger";
import { updateJobStatus } from "./lib/jobEvents";
import { getModerationProvider } from "./providers/moderationProviders";

// Burmese scene narration uses OpenAI's current flagship by default. Keep it
// separate from OPENAI_MODEL so routine story-planning calls can stay on a
// cheaper model without weakening the language-sensitive scene writer.
const DEFAULT_SCENE_SCRIPT_MODEL = "gpt-6.2-astra";

/** ARCHITECTURE.md §8.1: "Health check cron every 10 min". A plain
 * `setInterval`, not a dedicated BullMQ repeatable job -- this is a periodic
 * internal maintenance task with no payload, no per-run retry semantics, and
 * nothing a user or another job waits on; a BullMQ repeatable job would add
 * queue/worker/job-record machinery for no benefit over the simplest timer
 * that does the job. */
const HEALTH_CHECK_INTERVAL_MS = 10 * 60_000;

/**
 * Boots one BullMQ Worker per named queue (ARCHITECTURE.md §2). The `story`
 * queue dispatches on `job.data.type`: `STORY_PLAN` (M2 Task 2) and
 * `SCENE_SCRIPT` (M2 Task 3) both have real processors. The rest get a
 * no-op processor so the queue exists and is observable, pending their own
 * tasks.
 */
export interface WorkerHandle {
  workers: Record<QueueName, Worker>;
  /** The publisher's own duplicated connection, tracked here so `shutdown` can close it too. */
  publisherConnection: ReturnType<typeof createConnection>;
  /** The credential health-check cron's timer, tracked here so `shutdown` can clear it too (no dangling timer after a graceful shutdown). */
  healthCheckInterval: ReturnType<typeof setInterval>;
  videoQueue: Queue;
}

const MAX_VIDEO_WORKER_CONCURRENCY = 8;

/**
 * Keep the video queue's active job count within the capacity of the
 * currently usable provider credentials. If the worker starts more video
 * jobs than there are leases available, they occupy worker slots waiting for
 * a credential and can all hit videoClip.ts's pool-wait timeout together.
 * That turns otherwise usable provider accounts into Ken Burns fallbacks.
 */
async function resolveVideoWorkerConcurrency(): Promise<number> {
  const now = Date.now();
  const credentials = await prisma.providerCredential.findMany({
    where: {
      provider: { in: ["fal", "replicate", "hf_space"] },
      enabled: true,
      status: { in: ["HEALTHY", "COOLDOWN", "QUOTA_EXHAUSTED"] },
    },
    select: { status: true, cooldownUntil: true, quotaResetAt: true, maxConcurrency: true, dailyLimit: true, usedToday: true, meta: true },
  });
  const capacity = credentials.reduce((total, credential) => {
    const cooldownReady = credential.status === "HEALTHY" ||
      ((credential.status === "COOLDOWN" || credential.status === "QUOTA_EXHAUSTED") &&
        credential.quotaResetAt !== null && credential.quotaResetAt.getTime() <= now);
    const withinDailyLimit = credential.dailyLimit === null || credential.usedToday < credential.dailyLimit;
    const meta = credential.meta && typeof credential.meta === "object" && !Array.isArray(credential.meta)
      ? credential.meta as Record<string, unknown>
      : {};
    const quota = meta.hfZeroGpuQuota && typeof meta.hfZeroGpuQuota === "object" && !Array.isArray(meta.hfZeroGpuQuota)
      ? meta.hfZeroGpuQuota as Record<string, unknown>
      : {};
    const quotaResetPassed = credential.quotaResetAt !== null && credential.quotaResetAt.getTime() <= now;
    const enoughHfQuota = credential.status !== "QUOTA_EXHAUSTED" || quotaResetPassed ||
      (typeof quota.current === "number" && quota.current >= HF_VIDEO_QUOTA_MINIMUM_SECONDS);
    return cooldownReady && withinDailyLimit && enoughHfQuota ? total + credential.maxConcurrency : total;
  }, 0);

  // Keep one worker alive when no external video credential is usable so the
  // existing Ken Burns fallback remains available. Its real-provider call
  // will exhaust promptly; available credentials scale the worker pool up to
  // the process safety ceiling.
  return Math.max(1, Math.min(MAX_VIDEO_WORKER_CONCURRENCY, capacity));
}

async function resolveOpenAIApiKey(): Promise<string | undefined> {
  if (process.env.OPENAI_API_KEY) {
    return process.env.OPENAI_API_KEY;
  }

  const masterKey = process.env.MASTER_KEY;
  if (masterKey) {
    const credential = await prisma.providerCredential.findFirst({
      where: { provider: "openai", enabled: true, status: "HEALTHY" },
      orderBy: { priority: "asc" },
    });
    if (credential) {
      return decrypt(credential.secretEnc, masterKey);
    }
  }

  return undefined;
}

/** Same resolution order as `resolveOpenAIApiKey`: an explicit env key
 * first, then the encrypted `gemini` `ProviderCredential` row added through
 * the admin API. */
async function resolveGeminiApiKey(): Promise<string | undefined> {
  if (process.env.GOOGLE_API_KEY) {
    return process.env.GOOGLE_API_KEY;
  }

  const masterKey = process.env.MASTER_KEY;
  if (masterKey) {
    const credential = await prisma.providerCredential.findFirst({
      where: { provider: "gemini", enabled: true, status: "HEALTHY" },
      orderBy: { priority: "asc" },
    });
    if (credential) {
      return decrypt(credential.secretEnc, masterKey);
    }
  }

  return undefined;
}

/**
 * Builds the text `LLMProvider` for STORY_PLAN/SCENE_SCRIPT/VO-fit: Gemini
 * first (the project's preferred text provider -- Google's own models rank
 * highest on the BURMESE-SAN 2026 Burmese-language benchmark among models
 * that benchmark tested), OpenAI as the real fallback on any genuine
 * provider-availability failure (rate limit, quota, outage -- never on a
 * malformed-request bug on our own side, which surfaces as the terminal
 * BAD_INPUT code instead of silently retrying on the other provider and
 * masking it; see `FallbackLLMProvider`'s own doc comment). Missing real
 * credentials fail unless explicit mock mode is enabled.
 */
function buildTextLlm(
  geminiApiKeyPromise: Promise<string | undefined>,
  openAIApiKeyPromise: Promise<string | undefined>,
  openaiModel?: string,
): Promise<LLMProvider> {
  if (process.env.MOCK_PROVIDERS === "true") return Promise.resolve(new MockLLMProvider());
  return Promise.all([geminiApiKeyPromise, openAIApiKeyPromise]).then(([geminiKey, openaiKey]) => {
    const providers: LLMProvider[] = [];
    if (geminiKey) providers.push(new GeminiLLMProvider({ apiKey: geminiKey }));
    if (openaiKey) providers.push(new OpenAILLMProvider({ apiKey: openaiKey, model: openaiModel }));
    if (providers.length === 0) {
      throw new Error("No real text provider is configured. Add an enabled Gemini or OpenAI credential.");
    }
    if (providers.length === 1) return providers[0]!;
    return new FallbackLLMProvider(providers);
  });
}

export async function startWorkers(connection = createConnection()): Promise<WorkerHandle> {
  const videoConcurrency = await resolveVideoWorkerConcurrency();
  logger.info({ videoConcurrency }, "configured video worker concurrency from usable provider capacity");
  const publisherConnection = connection.duplicate();
  const publisher = new RedisPublisher(publisherConnection);
  const videoQueue = new Queue("video", { connection });
  // Text uses the explicit env key first, then the same encrypted
  // credential row used by image generation (`gemini` for Gemini, `openai`
  // for OpenAI). This keeps real script writing on when credentials are
  // supplied through the admin UI. Mock fixtures require explicit mock mode.
  const openAIApiKeyPromise = resolveOpenAIApiKey();
  const geminiApiKeyPromise = resolveGeminiApiKey();
  const llmPromise = buildTextLlm(geminiApiKeyPromise, openAIApiKeyPromise);
  const sceneScriptLlmPromise = buildTextLlm(
    geminiApiKeyPromise,
    openAIApiKeyPromise,
    process.env.OPENAI_SCENE_SCRIPT_MODEL ?? DEFAULT_SCENE_SCRIPT_MODEL,
  );
  // The TTS fit pass may need to shorten an overlong narration. Keep that
  // Burmese rewrite on the same capable model so timing fixes don't turn it
  // back into clipped or unnatural text.
  const voiceoverFitLlmPromise = sceneScriptLlmPromise;

  const workers: Record<QueueName, Worker> = {} as Record<QueueName, Worker>;

  for (const name of QUEUE_NAMES) {
    if (name === "story") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const type = (job.data as { type?: string }).type;
          if (type === "STORY_PLAN") {
            const payload = storyPlanPayloadSchema.parse(job.data);
            const apiKey = await openAIApiKeyPromise;
            return processStoryPlan(payload, {
              prisma,
              llm: await llmPromise,
              publisher,
              moderation: getModerationProvider({ apiKey }),
            });
          }
          if (type === "SCENE_SCRIPT") {
            const payload = sceneScriptPayloadSchema.parse(job.data);
            // sceneScript.ts queues its own MockLLMProvider fixture per chunk.
            return processSceneScript(payload, { prisma, llm: await sceneScriptLlmPromise, publisher });
          }
          if (type === "MUSIC_CUE") {
            // Same "story" queue as STORY_PLAN/SCENE_SCRIPT -- another
            // director-LLM text job, no dedicated queue name exists for it
            // (queues.ts is outside this task's Files allowed). Its own
            // RUNNING/SUCCEEDED/FAILED JobEvent + Job.status updates happen
            // inside processMusicCue itself, same as every processor here.
            const payload = musicCuePayloadSchema.parse(job.data);
            return processMusicCue(payload, { prisma, llm: await llmPromise });
          }
          return undefined;
        },
        // `concurrency: 4` (ARCHITECTURE.md §4.2's "run in parallel up to
        // the credential pool's concurrency") -- a simple fixed pool size,
        // not dynamically derived from the enabled credential count.
        { connection, concurrency: 4 },
      );
      workers[name].on("failed", async (job, error) => {
        const data = job?.data as { type?: string; jobId?: string; projectId?: string } | undefined;
        if (
          (data?.type !== "STORY_PLAN" && data?.type !== "SCENE_SCRIPT" && data?.type !== "MUSIC_CUE") ||
          !data.jobId ||
          !data.projectId
        )
          return;
        const record = await prisma.job.findUnique({ where: { id: data.jobId }, select: { status: true } }).catch(() => null);
        if (record?.status !== "FAILED") {
          await updateJobStatus(prisma, {
            jobId: data.jobId,
            status: "FAILED",
            errorCode: "WORKER_FAILED",
            errorMessage: error.message || "The story worker stopped unexpectedly.",
          });
          await publisher.publishJobProgress({ projectId: data.projectId, type: data.type, status: "FAILED" }).catch((publishError) => {
            logger.error({ jobId: data.jobId, err: publishError }, "Story failure progress publish failed");
          });
        }
      });
    } else if (name === "character-image") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = characterImagePayloadSchema.parse(job.data);
          return processCharacterImage(payload, { prisma, publisher });
        },
        { connection, concurrency: 4 },
      );
    } else if (name === "object-image") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = objectImagePayloadSchema.parse(job.data);
          return processObjectImage(payload, { prisma, publisher });
        },
        { connection, concurrency: 4 },
      );
    } else if (name === "scene-image") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = sceneImagePayloadSchema.parse(job.data);
          const result = await processSceneImage(payload, { prisma, publisher });
          // Bug fix: the only thing that used to queue a scene's VIDEO_CLIP
          // job once its image finished was SceneBoard.tsx's own SSE
          // handler -- a live browser tab subscribed to this project's
          // events. Close the tab, refresh, or navigate away mid-batch (a
          // 24-scene image regeneration can run for many minutes) and every
          // image that finishes afterward leaves its scene's clipStatus
          // stuck at "STALE" forever, with zero VIDEO_CLIP job ever created
          // -- confirmed against a real project where 15 of 24 scenes had
          // no VIDEO_CLIP row at all. `scenes/run/route.ts` sets
          // `clipStatus: "STALE"` the moment it queues a scene's image
          // (whether that's a first-time generation or a regeneration), so
          // "this image just succeeded and the scene is still STALE" is a
          // reliable, server-side signal that a fresh clip is wanted --
          // queue it here too, so the browser being open is no longer load-
          // bearing.
          //
          // Sub-clip aware: the scene's shared image chains a clip for each
          // STALE sub-clip that animates it (imageSource SCENE_IMAGE); a
          // fresh sub-clip's own image chains only that sub-clip's clip.
          // Status lives on the SceneSubClip row -- Scene.clipStatus is
          // computed on read, never stored.
          if (!result.skipped) {
            const staleSubClips = payload.subClipId
              ? await prisma.sceneSubClip.findMany({ where: { id: payload.subClipId, clipStatus: "STALE" } })
              : await prisma.sceneSubClip.findMany({
                  where: { sceneId: payload.sceneId, imageSource: "SCENE_IMAGE", clipStatus: "STALE" },
                });
            for (const subClip of staleSubClips) {
              const clipJobId = randomUUID();
              const idempotencyKey = createHash("sha256")
                .update(`VIDEO_CLIP:${payload.sceneId}:${subClip.id}:${clipJobId}`)
                .digest("hex");
              await prisma.job.create({
                data: {
                  id: clipJobId,
                  projectId: payload.projectId,
                  sceneId: payload.sceneId,
                  subClipId: subClip.id,
                  type: "VIDEO_CLIP",
                  status: "QUEUED",
                  maxAttempts: 4,
                  idempotencyKey,
                },
              });
              await prisma.sceneSubClip.update({ where: { id: subClip.id }, data: { clipStatus: "QUEUED" } });
              await videoQueue.add("video-job", {
                jobId: clipJobId,
                projectId: payload.projectId,
                sceneId: payload.sceneId,
                subClipId: subClip.id,
                forceRegenerate: true,
              });
              await publisher.publishJobProgress({
                projectId: payload.projectId,
                type: "VIDEO_CLIP",
                status: "QUEUED",
                sceneId: payload.sceneId,
              });
            }
          }
          return result;
        },
        { connection, concurrency: 4 },
      );
    } else if (name === "tts") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = ttsFitCheckPayloadSchema.parse(job.data);
          return processTtsFitCheck(payload, { prisma, publisher, llm: await voiceoverFitLlmPromise });
        },
        // Edge Read Aloud is a credentialless shared service and rejects
        // bursts of parallel websocket syntheses. Keep its queue serial so
        // scene batches don't all fail their audio streams at once.
        { connection, concurrency: 1 },
      );
    } else if (name === "video") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = videoClipPayloadSchema.parse(job.data);
          const liveConcurrency = await resolveVideoWorkerConcurrency();
          if (workers.video && workers.video.concurrency !== liveConcurrency) {
            workers.video.concurrency = liveConcurrency;
          }
          const result = await processVideoClip(payload, { prisma, publisher });
          if (result.source === "FALLBACK" && result.retryAt && !payload.quotaRetryAttempt) {
            const retryJobId = randomUUID();
            const idempotencyKey = createHash("sha256")
              .update(`VIDEO_CLIP:${payload.subClipId}:quota-reset:${result.retryAt.toISOString()}`)
              .digest("hex");
            await prisma.job.create({
              data: {
                id: retryJobId,
                projectId: payload.projectId,
                sceneId: payload.sceneId,
                subClipId: payload.subClipId,
                type: "VIDEO_CLIP",
                status: "QUEUED",
                maxAttempts: 4,
                idempotencyKey,
              },
            });
            await prisma.sceneSubClip.update({ where: { id: payload.subClipId }, data: { clipStatus: "QUEUED" } });
            const runAfter = result.retryAt.getTime() + 60_000;
            const delay = Math.max(60_000, runAfter - Date.now());
            await videoQueue.add(
              "video-job",
              { jobId: retryJobId, projectId: payload.projectId, sceneId: payload.sceneId, subClipId: payload.subClipId, forceRegenerate: true, quotaRetryAttempt: 1 },
              { delay },
            );
            await publisher.publishJobProgress({ projectId: payload.projectId, type: "VIDEO_CLIP", status: "QUEUED", sceneId: payload.sceneId });
            logger.info({ projectId: payload.projectId, sceneId: payload.sceneId, retryAt: new Date(runAfter).toISOString() }, "scheduled one motion retry after HF quota reset");
          }
          return result;
        },
        // Match active jobs to usable credential capacity. Per-account Redis
        // leases still coordinate other worker processes and enforce each
        // credential's maxConcurrency.
        { connection, concurrency: videoConcurrency },
      );
    } else if (name === "render") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = renderPayloadSchema.parse(job.data);
          return processRender(payload, { prisma, publisher });
        },
        // `concurrency: 2` (not 4, every other queue's fixed value) --
        // a render is CPU-bound local FFmpeg work, heavier per-job than
        // every other queue's work, so a smaller concurrency is the
        // deliberate, disclosed choice here, same reasoning as this file's
        // own `story`/`video` queue comments about a fixed (not
        // credential-pool-derived) concurrency, scaled down further for
        // render's heavier per-job cost.
        { connection, concurrency: 2 },
      );
    } else if (name === "zip") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = zipPayloadSchema.parse(job.data);
          return processZip(payload, { prisma, publisher });
        },
        // `concurrency: 2` -- same reasoning as this file's own `render`
        // queue comment: a ZIP job streams every asset's bytes through the
        // worker process and re-compresses them, heavier per-job than the
        // fixed-4 queues above, so it shares render's smaller pool size.
        { connection, concurrency: 2 },
      );
    } else {
      workers[name] = new Worker(name, async () => undefined, { connection });
    }
  }

  // `.unref()`: a running health-check interval alone should never keep the
  // Node process alive (same convention as this file's own shutdown-timeout
  // timer below); `shutdown()` still clears it explicitly on graceful exit.
  const healthCheckInterval = setInterval(() => {
    void runHealthCheck(prisma)
      .then(async () => {
        const concurrency = await resolveVideoWorkerConcurrency();
        if (workers.video.concurrency !== concurrency) {
          workers.video.concurrency = concurrency;
          logger.info({ videoConcurrency: concurrency }, "updated video worker concurrency from refreshed provider quotas");
        }
      })
      .catch((err) => {
        logger.error({ err }, "credential health-check cron failed");
      });
  }, HEALTH_CHECK_INTERVAL_MS).unref();

  return { workers, publisherConnection, healthCheckInterval, videoQueue };
}

/** Bound on how long SIGTERM waits for in-flight jobs before forcing worker close. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

export async function shutdown(handle: WorkerHandle, connection: ReturnType<typeof createConnection>) {
  const { workers, publisherConnection, healthCheckInterval } = handle;

  clearInterval(healthCheckInterval);

  const closeAll = Promise.all([
    ...Object.values(workers).map((w) => w.close()),
    handle.videoQueue?.close(),
  ]).then(() => "closed" as const);
  const timedOut = new Promise<"timeout">((resolve) => {
    setTimeout(() => resolve("timeout"), SHUTDOWN_TIMEOUT_MS).unref();
  });

  const outcome = await Promise.race([closeAll, timedOut]);
  if (outcome === "timeout") {
    console.warn(
      `shutdown: workers did not close within ${SHUTDOWN_TIMEOUT_MS}ms (a job may be stuck); forcing close`,
    );
    await Promise.all(Object.values(workers).map((w) => w.close(true))).catch((err) => {
      console.error("error force-closing workers", err);
    });
  }

  await prisma.$disconnect();
  connection.disconnect();
  publisherConnection.disconnect();
}

/* c8 ignore start -- process bootstrap, exercised by running the service, not unit tests */
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (isEntryPoint) {
  const connection = createConnection();
  void startWorkers(connection).then((handle) => {
    process.on("SIGTERM", () => {
      shutdown(handle, connection)
        .then(() => process.exit(0))
        .catch((err) => {
          console.error("error during shutdown", err);
          process.exit(1);
        });
    });
  }).catch((err) => {
    console.error("error starting workers", err);
    connection.disconnect();
    process.exit(1);
  });
}
/* c8 ignore stop */
