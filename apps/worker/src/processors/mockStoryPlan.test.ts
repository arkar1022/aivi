import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Queue, QueueEvents, Worker } from "bullmq";
import { MockLLMProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher, projectEventsChannel } from "../lib/redisPubSub";
import { mockStoryPlanPayloadSchema, processMockStoryPlan } from "./mockStoryPlan";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

/**
 * Integration test against live Postgres + Redis (per the task-04 brief's
 * Command: `docker compose -f infra/docker-compose.yml up -d postgres
 * redis && pnpm --filter @storyreel/worker test`).
 */
describe("story queue worker (mockStoryPlan)", () => {
  const connection = createConnection(REDIS_URL);
  let userId: string;
  let projectId: string;
  let jobId: string;
  let queue: Queue;
  let worker: Worker;
  let queueEvents: QueueEvents;

  beforeAll(async () => {
    userId = randomUUID();
    projectId = randomUUID();
    jobId = randomUUID();

    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.test` },
    });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 4 integration test project",
        status: "DRAFT",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "placeholder brief",
      },
    });
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "STORY_PLAN",
        status: "QUEUED",
        maxAttempts: 3,
        idempotencyKey: `test-${jobId}`,
      },
    });

    queue = new Queue("story", { connection });
    queueEvents = new QueueEvents("story", { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await prisma.jobEvent.deleteMany({ where: { jobId } });
    await prisma.job.deleteMany({ where: { id: jobId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("writes RUNNING then SUCCEEDED JobEvents and publishes a progress message", async () => {
    const publisher = new RedisPublisher(connection.duplicate());
    const llm = new MockLLMProvider();
    llm.queueResult({ title: "The Placeholder Tale" });

    const subscriber = connection.duplicate();
    await subscriber.subscribe(projectEventsChannel(projectId));
    const received: unknown[] = [];
    const gotMessage = new Promise<void>((resolve) => {
      subscriber.on("message", (_channel, message) => {
        received.push(JSON.parse(message));
        resolve();
      });
    });

    worker = new Worker(
      "story",
      async (job) => {
        const payload = mockStoryPlanPayloadSchema.parse(job.data);
        return processMockStoryPlan(payload, { prisma, llm, publisher });
      },
      { connection },
    );

    try {
      const job = await queue.add("story-job", { jobId, projectId });
      await job.waitUntilFinished(queueEvents, 10_000);
      await gotMessage;

      const events = await prisma.jobEvent.findMany({
        where: { jobId },
        orderBy: { at: "asc" },
      });
      expect(events.map((e) => e.message)).toEqual(["RUNNING", "SUCCEEDED"]);

      expect(received).toEqual([{ projectId, type: "STORY_PLAN", status: "SUCCEEDED" }]);
    } finally {
      await subscriber.unsubscribe();
      await subscriber.quit();
      // Close this test's worker immediately rather than waiting for
      // afterAll: a worker left open would otherwise race the next test's
      // own worker for jobs added to the same "story" queue.
      await worker.close();
    }
  }, 15_000);

  it("writes RUNNING then FAILED JobEvents and publishes a FAILED progress message on a thrown ProviderError", async () => {
    const failJobId = randomUUID();
    await prisma.job.create({
      data: {
        id: failJobId,
        projectId,
        type: "STORY_PLAN",
        status: "QUEUED",
        maxAttempts: 3,
        idempotencyKey: `test-${failJobId}`,
      },
    });

    const publisher = new RedisPublisher(connection.duplicate());
    const llm = new MockLLMProvider();
    llm.queueError("OUTPUT_INVALID", "mock provider failure");

    const subscriber = connection.duplicate();
    await subscriber.subscribe(projectEventsChannel(projectId));
    const received: unknown[] = [];
    const gotMessage = new Promise<void>((resolve) => {
      subscriber.on("message", (_channel, message) => {
        received.push(JSON.parse(message));
        resolve();
      });
    });

    const failWorker = new Worker(
      "story",
      async (job) => {
        const payload = mockStoryPlanPayloadSchema.parse(job.data);
        return processMockStoryPlan(payload, { prisma, llm, publisher });
      },
      { connection },
    );

    try {
      const job = await queue.add("story-job-fail", { jobId: failJobId, projectId });
      await expect(job.waitUntilFinished(queueEvents, 10_000)).rejects.toThrow();
      await gotMessage;

      const events = await prisma.jobEvent.findMany({
        where: { jobId: failJobId },
        orderBy: { at: "asc" },
      });
      expect(events.map((e) => e.message)).toEqual(["RUNNING", "FAILED"]);

      expect(received).toEqual([{ projectId, type: "STORY_PLAN", status: "FAILED" }]);
    } finally {
      await subscriber.unsubscribe();
      await subscriber.quit();
      await failWorker.close();
      await prisma.jobEvent.deleteMany({ where: { jobId: failJobId } });
      await prisma.job.deleteMany({ where: { id: failJobId } });
    }
  }, 15_000);
});
