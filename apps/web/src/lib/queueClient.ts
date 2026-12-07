import { Queue } from "bullmq";
import IORedis from "ioredis";

/**
 * Thin BullMQ client for apps/web's own enqueue calls — same queue name
 * ("story") and Redis connection shape as apps/worker/src/queues.ts
 * (ARCHITECTURE.md §2); duplicated here rather than imported because
 * apps/worker is a different task's Files, and this file's own Files
 * allowed list is `apps/web/src/lib/queueClient.ts` only.
 */
export function createConnection(redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379"): IORedis {
  return new IORedis(redisUrl, { maxRetriesPerRequest: null });
}

let storyQueue: Queue | undefined;

/** Lazily-created singleton `story` queue, matching apps/worker's `QUEUE_NAMES[0]`. */
export function getStoryQueue(connection: IORedis = createConnection()): Queue {
  if (!storyQueue) {
    storyQueue = new Queue("story", { connection });
  }
  return storyQueue;
}

let characterImageQueue: Queue | undefined;

/** Lazily-created singleton `character-image` queue, same shape as `getStoryQueue()`. */
export function getCharacterImageQueue(connection: IORedis = createConnection()): Queue {
  if (!characterImageQueue) {
    characterImageQueue = new Queue("character-image", { connection });
  }
  return characterImageQueue;
}

let sceneImageQueue: Queue | undefined;

/** Lazily-created singleton `scene-image` queue, same shape as `getStoryQueue()`. */
export function getSceneImageQueue(connection: IORedis = createConnection()): Queue {
  if (!sceneImageQueue) {
    sceneImageQueue = new Queue("scene-image", { connection });
  }
  return sceneImageQueue;
}
