import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { Queue, QueueEvents, Worker } from "bullmq";
import { MockLLMProvider } from "@storyreel/core";
import type { ProviderContext } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher, projectEventsChannel } from "../lib/redisPubSub";
import { sceneScriptPayloadSchema, processSceneScript } from "./sceneScript";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
// A test-only BullMQ queue name, distinct from the real "story" queue (same
// reasoning as storyPlan.test.ts: vitest runs test files concurrently
// against one live Redis, and two files' Workers on one queue name race
// each other's jobs).
const QUEUE_NAME = `scene-script-test-${randomUUID()}`;

/** Records every `req` passed to `json()`, then delegates to MockLLMProvider -- lets a test observe the second chunk's recorded LLM input (continuity carry) without changing processSceneScript's own contract. */
class RecordingMockLLMProvider extends MockLLMProvider {
  requests: { system: string; input: unknown[]; schemaName: string }[] = [];

  override async json<T>(
    req: { system: string; input: unknown[]; schemaName: string; schema: object; zod: ZodType<T> },
    ctx: ProviderContext,
  ): Promise<T> {
    this.requests.push({ system: req.system, input: req.input, schemaName: req.schemaName });
    return super.json(req, ctx);
  }
}

/**
 * Integration test against live Postgres + Redis (same style as
 * `storyPlan.test.ts`), exercising the real SCENE_SCRIPT processor:
 * chunking, continuity carry, VO-budget/index/character-ref checks, Scene
 * persistence, `Project.status`.
 */
describe("story queue worker (sceneScript)", () => {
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
        title: "Task 3 integration test project",
        status: "STORY_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        // 85s / 5s-per-scene = 17 scenes -> chunks of 15 + 2 (the brief's
        // "Done when" example).
        targetSeconds: 85,
        genre: "folk tale",
        audience: "kids",
        brief: "A grandmother teaches her grandchild an old folk tale.",
      },
    });
    await prisma.character.createMany({
      data: [
        {
          id: randomUUID(),
          projectId,
          slug: "c1",
          name: "ဇာတ်ဆောင်",
          nameEn: "Lead Character",
          role: "protagonist",
          description: "The story's main character.",
          personality: "brave and curious",
          imagePrompt: "Full body character reference sheet.",
          visualAnchor: "A friendly character, simple silhouette.",
          referenceImageIds: [],
          order: 0,
        },
        {
          id: randomUUID(),
          projectId,
          slug: "c2",
          name: "လက်ထောက်ဇာတ်ကောင်",
          nameEn: "Supporting Character",
          role: "supporting",
          description: "A character who helps the lead.",
          personality: "loyal and cheerful",
          imagePrompt: "Full body character reference sheet.",
          visualAnchor: "A friendly character, simple silhouette.",
          referenceImageIds: [],
          order: 1,
        },
      ],
    });
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "SCENE_SCRIPT",
        status: "QUEUED",
        maxAttempts: 3,
        idempotencyKey: `test-${jobId}`,
      },
    });

    queue = new Queue(QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.jobEvent.deleteMany({ where: { jobId } });
    await prisma.job.deleteMany({ where: { id: jobId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it(
    "persists all 17 Scene rows in index order, carries the first chunk's last 2 scenes into the second chunk's request, and sets status SCENES_READY",
    async () => {
      const publisher = new RedisPublisher(connection.duplicate());
      const llm = new RecordingMockLLMProvider();

      worker = new Worker(
        QUEUE_NAME,
        async (job) => {
          const payload = sceneScriptPayloadSchema.parse(job.data);
          return processSceneScript(payload, { prisma, llm, publisher });
        },
        { connection },
      );

      try {
        const job = await queue.add("story-job", { jobId, projectId });
        await job.waitUntilFinished(queueEvents, 10_000);

        const scenes = await prisma.scene.findMany({ where: { projectId }, orderBy: { index: "asc" } });
        expect(scenes).toHaveLength(17);
        expect(scenes.map((s) => s.index)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));

        const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
        expect(project.status).toBe("SCENES_READY");

        // Two chunks (1..15, 16..17) -> two LLM calls; the second chunk's
        // recorded input carries the first chunk's last 2 scenes (indices
        // 14 and 15) as `previous_scenes`.
        expect(llm.requests).toHaveLength(2);
        const secondChunkInput = JSON.parse(
          (llm.requests[1]!.input[0] as { text: string }).text,
        ) as { previous_scenes: { index: number }[] };
        expect(secondChunkInput.previous_scenes.map((s) => s.index)).toEqual([14, 15]);

        const firstChunkInput = JSON.parse(
          (llm.requests[0]!.input[0] as { text: string }).text,
        ) as { previous_scenes: unknown[] };
        expect(firstChunkInput.previous_scenes).toEqual([]);

        const events = await prisma.jobEvent.findMany({ where: { jobId }, orderBy: { at: "asc" } });
        expect(events.map((e) => e.message)).toEqual(["RUNNING", "SUCCEEDED"]);
      } finally {
        await worker.close();
      }
    },
    15_000,
  );
});
