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

/**
 * Lazily-created singleton `story` queue, matching apps/worker's
 * `QUEUE_NAMES[0]`. `connection` is optional, not a `= createConnection()`
 * default: a JS default-parameter expression is evaluated on every call
 * where the argument is omitted, regardless of whether the function body
 * ends up using it — so a `= createConnection()` default silently opened
 * (and leaked) a fresh Redis connection on every call even once the
 * singleton below already existed (M3 track-end review round 2 caught this
 * surviving the first fix pass on the two newer queues below; fixed here
 * for all three at once since it's the same root cause).
 */
export function getStoryQueue(connection?: IORedis): Queue {
  if (!storyQueue) {
    storyQueue = new Queue("story", { connection: connection ?? createConnection() });
  }
  return storyQueue;
}

let characterImageQueue: Queue | undefined;

/** Lazily-created singleton `character-image` queue, same shape as `getStoryQueue()`. */
export function getCharacterImageQueue(connection?: IORedis): Queue {
  if (!characterImageQueue) {
    characterImageQueue = new Queue("character-image", { connection: connection ?? createConnection() });
  }
  return characterImageQueue;
}

let objectImageQueue: Queue | undefined;

/** Lazily-created singleton `object-image` queue, same shape as `getCharacterImageQueue()`. */
export function getObjectImageQueue(connection?: IORedis): Queue {
  if (!objectImageQueue) {
    objectImageQueue = new Queue("object-image", { connection: connection ?? createConnection() });
  }
  return objectImageQueue;
}

let sceneImageQueue: Queue | undefined;

/** Lazily-created singleton `scene-image` queue, same shape as `getStoryQueue()`. */
export function getSceneImageQueue(connection?: IORedis): Queue {
  if (!sceneImageQueue) {
    sceneImageQueue = new Queue("scene-image", { connection: connection ?? createConnection() });
  }
  return sceneImageQueue;
}

let ttsQueue: Queue | undefined;

/** Lazily-created singleton `tts` queue, same shape as `getStoryQueue()`. */
export function getTtsQueue(connection?: IORedis): Queue {
  if (!ttsQueue) {
    ttsQueue = new Queue("tts", { connection: connection ?? createConnection() });
  }
  return ttsQueue;
}

let videoQueue: Queue | undefined;

/** Lazily-created singleton `video` queue, same shape as `getStoryQueue()`. */
export function getVideoQueue(connection?: IORedis): Queue {
  if (!videoQueue) {
    videoQueue = new Queue("video", { connection: connection ?? createConnection() });
  }
  return videoQueue;
}

let renderQueue: Queue | undefined;

/** Lazily-created singleton `render` queue, same shape as `getStoryQueue()`. */
export function getRenderQueue(connection?: IORedis): Queue {
  if (!renderQueue) {
    renderQueue = new Queue("render", { connection: connection ?? createConnection() });
  }
  return renderQueue;
}

let zipQueue: Queue | undefined;

/** Lazily-created singleton `zip` queue, same shape as `getStoryQueue()`. */
export function getZipQueue(connection?: IORedis): Queue {
  if (!zipQueue) {
    zipQueue = new Queue("zip", { connection: connection ?? createConnection() });
  }
  return zipQueue;
}
