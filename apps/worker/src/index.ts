import { Worker } from "bullmq";
import { MockLLMProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { QUEUE_NAMES, createConnection, type QueueName } from "./queues";
import { RedisPublisher } from "./lib/redisPubSub";
import { storyPlanPayloadSchema, processStoryPlan } from "./processors/storyPlan";
import { sceneScriptPayloadSchema, processSceneScript } from "./processors/sceneScript";
import { characterImagePayloadSchema, processCharacterImage } from "./processors/characterImage";
import { sceneImagePayloadSchema, processSceneImage } from "./processors/sceneImage";
import { ttsFitCheckPayloadSchema, processTtsFitCheck } from "./processors/ttsFitCheck";
import { videoClipPayloadSchema, processVideoClip } from "./processors/videoClip";
import { renderPayloadSchema, processRender } from "./processors/render";
import { zipPayloadSchema, processZip } from "./processors/zip";
import { runHealthCheck } from "./lib/credentialHealthCheck";
import { logger } from "./lib/logger";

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
}

export function startWorkers(connection = createConnection()): WorkerHandle {
  const publisherConnection = connection.duplicate();
  const publisher = new RedisPublisher(publisherConnection);
  const llm = new MockLLMProvider();

  const workers: Record<QueueName, Worker> = {} as Record<QueueName, Worker>;

  for (const name of QUEUE_NAMES) {
    if (name === "story") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const type = (job.data as { type?: string }).type;
          if (type === "STORY_PLAN") {
            const payload = storyPlanPayloadSchema.parse(job.data);
            // storyPlan.ts queues its own MockLLMProvider fixture from the
            // request's own input (MOCK_PROVIDERS=true for all of M2).
            return processStoryPlan(payload, { prisma, llm, publisher });
          }
          if (type === "SCENE_SCRIPT") {
            const payload = sceneScriptPayloadSchema.parse(job.data);
            // sceneScript.ts queues its own MockLLMProvider fixture per chunk.
            return processSceneScript(payload, { prisma, llm, publisher });
          }
          return undefined;
        },
        // `concurrency: 4` (ARCHITECTURE.md §4.2's "run in parallel up to
        // the credential pool's concurrency") -- a simple fixed pool size,
        // not dynamically derived from the enabled credential count.
        { connection, concurrency: 4 },
      );
    } else if (name === "character-image") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = characterImagePayloadSchema.parse(job.data);
          return processCharacterImage(payload, { prisma, publisher });
        },
        { connection, concurrency: 4 },
      );
    } else if (name === "scene-image") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = sceneImagePayloadSchema.parse(job.data);
          return processSceneImage(payload, { prisma, publisher });
        },
        { connection, concurrency: 4 },
      );
    } else if (name === "tts") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = ttsFitCheckPayloadSchema.parse(job.data);
          return processTtsFitCheck(payload, { prisma, publisher });
        },
        { connection, concurrency: 4 },
      );
    } else if (name === "video") {
      workers[name] = new Worker(
        name,
        async (job) => {
          const payload = videoClipPayloadSchema.parse(job.data);
          return processVideoClip(payload, { prisma, publisher });
        },
        // `concurrency: 4` -- fixed, same established convention as the
        // other queues above (never derived from the credential pool's
        // size; see this file's own `story` queue comment).
        { connection, concurrency: 4 },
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
    runHealthCheck(prisma).catch((err) => {
      logger.error({ err }, "credential health-check cron failed");
    });
  }, HEALTH_CHECK_INTERVAL_MS).unref();

  return { workers, publisherConnection, healthCheckInterval };
}

/** Bound on how long SIGTERM waits for in-flight jobs before forcing worker close. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

export async function shutdown(handle: WorkerHandle, connection: ReturnType<typeof createConnection>) {
  const { workers, publisherConnection, healthCheckInterval } = handle;

  clearInterval(healthCheckInterval);

  const closeAll = Promise.all(Object.values(workers).map((w) => w.close())).then(() => "closed" as const);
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
  const handle = startWorkers(connection);

  process.on("SIGTERM", () => {
    shutdown(handle, connection)
      .then(() => process.exit(0))
      .catch((err) => {
        console.error("error during shutdown", err);
        process.exit(1);
      });
  });
}
/* c8 ignore stop */
