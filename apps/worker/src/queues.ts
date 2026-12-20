import { Queue } from "bullmq";
import IORedis from "ioredis";

/**
 * Named queues, one per pipeline stage, transcribed verbatim from
 * ARCHITECTURE.md §2's worker diagram:
 *   "Queues: story · character-image · scene-image · video · tts
 *            · fit-check · render · zip"
 */
export const QUEUE_NAMES = [
  "story",
  "character-image",
  "object-image",
  "scene-image",
  "video",
  "tts",
  "fit-check",
  "render",
  "zip",
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

/** Shared ioredis connection, built from REDIS_URL (BullMQ requires maxRetriesPerRequest: null). */
export function createConnection(redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379"): IORedis {
  return new IORedis(redisUrl, { maxRetriesPerRequest: null });
}

/** One BullMQ Queue per stage, sharing a single Redis connection. */
export function createQueues(connection: IORedis = createConnection()): Record<QueueName, Queue> {
  const queues = {} as Record<QueueName, Queue>;
  for (const name of QUEUE_NAMES) {
    queues[name] = new Queue(name, { connection });
  }
  return queues;
}
