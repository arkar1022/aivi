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
 * A real Postgres query, not Redis: `Job.status` is the live source of truth
 * for in-flight pipelines (unlike the calendar-day projects counter above,
 * which has no natural row to count against once a day rolls over).
 * `project: { userId }` reaches `Job`'s owner through its `project` relation
 * (`Job.projectId` -> `Project.id` -> `Project.userId`; confirmed against
 * packages/db/prisma/schema.prisma -- `Job` has no `userId` column of its
 * own). Returns `true` (allowed) when the count is strictly less than
 * `limit`, since the count reflects jobs already in flight and the caller is
 * asking whether one more would still fit under the cap.
 */
export async function checkConcurrentPipelines(
  prisma: PrismaClient,
  userId: string,
  limit = 3,
): Promise<boolean> {
  const count = await prisma.job.count({
    where: {
      status: { in: ["QUEUED", "RUNNING"] },
      project: { userId },
    },
  });

  return count < limit;
}
