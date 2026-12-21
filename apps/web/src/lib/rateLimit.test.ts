import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import IORedis from "ioredis";
import { prisma } from "@storyreel/db";
import { checkConcurrentPipelines, checkProjectsPerDay } from "./rateLimit";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

/**
 * Live-Redis + live-Postgres tests (brief's Command: `pnpm --filter
 * @storyreel/web test`). `checkProjectsPerDay` is proven with an injected
 * `now` on both sides of a simulated UTC day boundary, never a real 24-hour
 * wait. `checkConcurrentPipelines` seeds a mix of in-flight and terminal Job
 * rows against live Postgres and confirms only QUEUED/RUNNING count.
 */
describe("checkProjectsPerDay", () => {
  const redis = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });

  afterAll(async () => {
    redis.disconnect();
  });

  it("allows exactly `limit` creations then blocks the next one on the same injected date", async () => {
    const userId = randomUUID();
    const now = new Date("2026-12-07T12:00:00.000Z");
    const limit = 3;

    expect(await checkProjectsPerDay(redis, userId, limit, now)).toBe(true);
    expect(await checkProjectsPerDay(redis, userId, limit, now)).toBe(true);
    expect(await checkProjectsPerDay(redis, userId, limit, now)).toBe(true);
    expect(await checkProjectsPerDay(redis, userId, limit, now)).toBe(false);
  });

  it("a different injected date (a new UTC day) resets the count back to allowing creation", async () => {
    const userId = randomUUID();
    const limit = 1;
    const day1 = new Date("2026-12-07T23:59:00.000Z");
    const day2 = new Date("2026-12-08T00:01:00.000Z");

    expect(await checkProjectsPerDay(redis, userId, limit, day1)).toBe(true);
    expect(await checkProjectsPerDay(redis, userId, limit, day1)).toBe(false);
    expect(await checkProjectsPerDay(redis, userId, limit, day2)).toBe(true);
  });
});

describe("checkConcurrentPipelines", () => {
  let userId: string;
  // checkConcurrentPipelines counts DISTINCT active projects, not raw Job
  // rows (a single Generate-all legitimately enqueues many jobs under one
  // project), so each seeded job below lives in its OWN project.
  const projectIds: string[] = [];
  const jobIds: string[] = [];

  afterAll(async () => {
    await prisma.job.deleteMany({ where: { id: { in: jobIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  async function seedJob(status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED"): Promise<void> {
    const projectId = randomUUID();
    projectIds.push(projectId);
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "rate limit test project",
        status: "DRAFT",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    const jobId = randomUUID();
    jobIds.push(jobId);
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "STORY_PLAN",
        status,
        maxAttempts: 3,
        idempotencyKey: randomUUID(),
      },
    });
  }

  it("counts only QUEUED/RUNNING jobs' distinct projects and blocks once the count reaches the limit", async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, role: "USER" } });

    // Terminal jobs never count toward the limit.
    await seedJob("SUCCEEDED");
    await seedJob("FAILED");

    const limit = 2;
    expect(await checkConcurrentPipelines(prisma, userId, limit)).toBe(true);

    await seedJob("QUEUED");
    expect(await checkConcurrentPipelines(prisma, userId, limit)).toBe(true);

    await seedJob("RUNNING");
    expect(await checkConcurrentPipelines(prisma, userId, limit)).toBe(false);
  });
});
