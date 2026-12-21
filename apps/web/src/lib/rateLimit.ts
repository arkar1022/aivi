import type IORedis from "ioredis";
import type { PrismaClient } from "@storyreel/db";
import { createConnection } from "./queueClient";

/**
 * ARCHITECTURE.md §12's "Rate limiting per user (projects/day, concurrent
 * pipelines)" + §14's "Timezone of quota resets (store UTC)" -- a second,
 * independent gate alongside Task 1 (M8 Hardening)'s budget.ts, read by
 * `POST /api/projects` (projects/day) and the four job-creation routes
 * (characters/generate, scenes/generate, scenes/run, story/generate;
 * concurrent pipelines).
 */

let redisClient: IORedis | undefined;

/**
 * Lazily-created singleton Redis connection for this module's own counters,
 * reusing `queueClient.ts`'s `createConnection()` (same `REDIS_URL` env
 * convention as apps/worker/src/queues.ts's `createConnection()`) rather
 * than opening a fresh connection per request -- same singleton-connection
 * precedent as `queueClient.ts`'s `getStoryQueue()` et al. Exported so the
 * routes that call `checkProjectsPerDay`/need a Redis handle for it can
 * share this one connection instead of each constructing their own.
 */
export function getRateLimitRedis(): IORedis {
  if (!redisClient) {
    redisClient = createConnection();
  }
  return redisClient;
}

/**
 * `now` is a parameter (not read internally via `new Date()` at the UTC-date
 * derivation site) so tests can inject a specific date rather than waiting
 * for a real UTC day boundary (ARCHITECTURE.md §14: quota resets are stored
 * in UTC, so the calendar date used for the Redis key is always `now`'s UTC
 * date, never the server's local timezone).
 *
 * Key shape: `ratelimit:projects:${userId}:${utcDateString}`, e.g.
 * `ratelimit:projects:abc123:2026-12-07`. `INCR` is atomic per key; the
 * expiry is set only on the key's first increment (`INCR` returning `1`) so
 * a concurrent request racing the same first increment never doubles the
 * TTL, and 2 days (not 1) gives a generous cleanup margin rather than
 * expiring the key exactly at the UTC day boundary it's keyed to.
 */
export async function checkProjectsPerDay(
  redis: IORedis,
  userId: string,
  limit = 10,
  now = new Date(),
): Promise<boolean> {
  const utcDateString = now.toISOString().slice(0, 10);
  const key = `ratelimit:projects:${userId}:${utcDateString}`;

  const incrementedValue = await redis.incr(key);
  if (incrementedValue === 1) {
    await redis.expire(key, 60 * 60 * 24 * 2);
  }

  return incrementedValue <= limit;
}

/**
 * Count active projects, not scene-level Job rows. A single Generate all
 * request legitimately enqueues many image/audio jobs, and clips are queued
 * as those images finish. Counting each row as a separate pipeline caused
 * one project to block its own later scene requests. `distinct` keeps this
 * limit focused on simultaneous project workflows.
 */
export async function checkConcurrentPipelines(
  prisma: PrismaClient,
  userId: string,
  limit = 3,
): Promise<boolean> {
  const status = await getConcurrentPipelineStatus(prisma, userId, limit);
  return status.allowed;
}

export const CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS = 30;

export async function getConcurrentPipelineStatus(
  prisma: PrismaClient,
  userId: string,
  limit = 3,
): Promise<{ allowed: boolean; activePipelines: number; limit: number }> {
  const activeProjects = await prisma.job.findMany({
    where: {
      status: { in: ["QUEUED", "RUNNING"] },
      project: { userId },
    },
    distinct: ["projectId"],
    select: { projectId: true },
  });
  const count = activeProjects.length;

  return { allowed: count < limit, activePipelines: count, limit };
}
