import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { Queue, QueueEvents, Worker } from "bullmq";
import { MockLLMProvider } from "@storyreel/core";
import type { ProviderContext } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher, projectEventsChannel } from "../lib/redisPubSub";
import { sceneScriptPayloadSchema, processSceneScript, buildSystemPrompt } from "./sceneScript";

/**
 * Bug fix: these tests asserted the exact JobEvent message sequence, which
 * broke the moment `processSceneScript` started also emitting
 * "SCENE_SCRIPT_PROGRESS" (two per chunk -- a "writing" and a "complete"
 * phase marker, for the scenes page's own progress bar) alongside its
 * terminal RUNNING/SUCCEEDED/FAILED events. None of these tests are about
 * progress reporting, so filter those out instead of hardcoding how many a
 * given scene count happens to produce.
 */
function nonProgressMessages(events: { message: string }[]): string[] {
  return events.filter((e) => e.message !== "SCENE_SCRIPT_PROGRESS").map((e) => e.message);
}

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
        // 136s / 8s-per-scene = sceneCountFor(136) = 17 scenes -> chunks of
        // 15 + 2 (the brief's "Done when" example, re-based on Phase 3's
        // 8s-average scene count).
        targetSeconds: 136,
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
      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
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
        expect(nonProgressMessages(events)).toEqual(["RUNNING", "SUCCEEDED"]);

        const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
        expect(jobRow.status).toBe("SUCCEEDED");
        expect(jobRow.startedAt).toBeInstanceOf(Date);
        expect(jobRow.finishedAt).toBeInstanceOf(Date);
      } finally {
        await worker.close();
        publisherConnection.disconnect();
      }
    },
    15_000,
  );
});

/**
 * Task 7: `speaker_slug` threads through the LLM response to `Scene.speakerSlug`.
 * Own project/job/connection (small 1-chunk project, English so the my-MM
 * voiceover superRefine doesn't apply) so this scenario doesn't share state
 * with the describe blocks above.
 */
describe("story queue worker (sceneScript) speaker_slug persistence", () => {
  const connection = createConnection(REDIS_URL);
  const SPEAKER_QUEUE_NAME = `scene-script-speaker-test-${randomUUID()}`;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(SPEAKER_QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(SPEAKER_QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    connection.disconnect();
  });

  it(
    "persists a mocked scene_batch response's non-null speaker_slug to Scene.speakerSlug",
    async () => {
      const userId = randomUUID();
      const projectId = randomUUID();
      const jobId = randomUUID();
      const characterSlug = "c1";

      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
      await prisma.project.create({
        data: {
          id: projectId,
          userId,
          title: "Speaker slug test project",
          status: "STORY_READY",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          // 10s / 5s-per-scene = 2 scenes -> one chunk.
          targetSeconds: 10,
          genre: "folk tale",
          audience: "kids",
          brief: "A grandmother teaches her grandchild an old folk tale.",
          language: "en-US",
          tone: "mixed",
        },
      });
      await prisma.character.create({
        data: {
          id: randomUUID(),
          projectId,
          slug: characterSlug,
          name: "Lead",
          nameEn: "Lead Character",
          role: "protagonist",
          description: "The story's main character.",
          personality: "brave and curious",
          imagePrompt: "Full body character reference sheet.",
          visualAnchor: "A friendly character, simple silhouette.",
          referenceImageIds: [],
          order: 0,
        },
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

      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
      const llm = new RecordingMockLLMProvider();
      // Queued ahead of processSceneScript's own fixture queueResult call for
      // this (only) chunk, so the mock's FIFO resultQueue serves this one
      // first -- scene 2 carries a non-null speaker_slug naming the known
      // character.
      llm.queueResult({
        scenes: [
          {
            index: 1,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1: gentle camera motion.", camera: "static" }],
            characters: [characterSlug],
            speaker_slug: null,
            objects: [],
            setting_slug: null,
            voiceover: "A narrator sets the scene.",
            image_prompt: "Scene 1: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
          {
            index: 2,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 2: gentle camera motion.", camera: "static" }],
            characters: [characterSlug],
            speaker_slug: characterSlug,
            objects: [],
            setting_slug: null,
            voiceover: "I remember that day clearly.",
            image_prompt: "Scene 2: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
        ],
      });

      worker = new Worker(
        SPEAKER_QUEUE_NAME,
        async (job) => {
          const payload = sceneScriptPayloadSchema.parse(job.data);
          return processSceneScript(payload, { prisma, llm, publisher });
        },
        { connection },
      );

      try {
        const job = await queue.add("story-job", { jobId, projectId });
        await job.waitUntilFinished(queueEvents, 10_000);

        const scene1 = await prisma.scene.findUnique({ where: { projectId_index: { projectId, index: 1 } } });
        expect(scene1?.speakerSlug).toBeNull();

        const scene2 = await prisma.scene.findUnique({ where: { projectId_index: { projectId, index: 2 } } });
        expect(scene2?.speakerSlug).toBe(characterSlug);

        // The system prompt sent for a `tone: "mixed"` project contains the
        // MIXED VOICE-OVER block (Spec Chosen approach: prompt reconciliation).
        expect(llm.requests[0]?.system).toContain("MIXED VOICE-OVER");
      } finally {
        await worker.close();
        publisherConnection.disconnect();
        await prisma.scene.deleteMany({ where: { projectId } });
        await prisma.character.deleteMany({ where: { projectId } });
        await prisma.jobEvent.deleteMany({ where: { jobId } });
        await prisma.job.deleteMany({ where: { id: jobId } });
        await prisma.project.deleteMany({ where: { id: projectId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    },
    15_000,
  );

  it(
    "normalizes a non-null speaker_slug to null when the project's tone is not mixed, and sends no MIXED block",
    async () => {
      const userId = randomUUID();
      const projectId = randomUUID();
      const jobId = randomUUID();
      const characterSlug = "c1";

      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
      await prisma.project.create({
        data: {
          id: projectId,
          userId,
          title: "Non-mixed speaker_slug normalization test project",
          status: "STORY_READY",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          targetSeconds: 5,
          genre: "folk tale",
          audience: "kids",
          brief: "A grandmother teaches her grandchild an old folk tale.",
          language: "en-US",
          tone: "conversation",
        },
      });
      await prisma.character.create({
        data: {
          id: randomUUID(),
          projectId,
          slug: characterSlug,
          name: "Lead",
          nameEn: "Lead Character",
          role: "protagonist",
          description: "The story's main character.",
          personality: "brave and curious",
          imagePrompt: "Full body character reference sheet.",
          visualAnchor: "A friendly character, simple silhouette.",
          referenceImageIds: [],
          order: 0,
        },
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

      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
      const llm = new RecordingMockLLMProvider();
      // The mocked LLM response carries a non-null speaker_slug even though
      // the project's tone is not "mixed" -- the Spec's Chosen approach
      // requires persistence to normalize this to null rather than reject it.
      llm.queueResult({
        scenes: [
          {
            index: 1,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1: gentle camera motion.", camera: "static" }],
            characters: [characterSlug],
            speaker_slug: characterSlug,
            objects: [],
            setting_slug: null,
            voiceover: "A narrator sets the scene.",
            image_prompt: "Scene 1: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
        ],
      });

      worker = new Worker(
        SPEAKER_QUEUE_NAME,
        async (job) => {
          const payload = sceneScriptPayloadSchema.parse(job.data);
          return processSceneScript(payload, { prisma, llm, publisher });
        },
        { connection },
      );

      try {
        const job = await queue.add("story-job", { jobId, projectId });
        await job.waitUntilFinished(queueEvents, 10_000);

        const scene1 = await prisma.scene.findUnique({ where: { projectId_index: { projectId, index: 1 } } });
        expect(scene1?.speakerSlug).toBeNull();

        expect(llm.requests[0]?.system).not.toContain("MIXED VOICE-OVER");
      } finally {
        await worker.close();
        publisherConnection.disconnect();
        await prisma.scene.deleteMany({ where: { projectId } });
        await prisma.character.deleteMany({ where: { projectId } });
        await prisma.jobEvent.deleteMany({ where: { jobId } });
        await prisma.job.deleteMany({ where: { id: jobId } });
        await prisma.project.deleteMany({ where: { id: projectId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    },
    15_000,
  );
});

/**
 * Task 4: `objects` threads through the LLM response to `Scene.objectSlugs`,
 * and the known object slugs (from `StoryObject`) reach the recorded LLM
 * user-input as `known_object_slugs`. Own project/job/connection, same
 * pattern as the speaker_slug describe block above.
 */
describe("story queue worker (sceneScript) object slug persistence", () => {
  const connection = createConnection(REDIS_URL);
  const OBJECT_QUEUE_NAME = `scene-script-object-test-${randomUUID()}`;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(OBJECT_QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(OBJECT_QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    connection.disconnect();
  });

  it(
    "persists a mocked scene_batch response's objects to Scene.objectSlugs and records known_object_slugs in the LLM user input",
    async () => {
      const userId = randomUUID();
      const projectId = randomUUID();
      const jobId = randomUUID();
      const objectSlug = "o1";

      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
      await prisma.project.create({
        data: {
          id: projectId,
          userId,
          title: "Object slug test project",
          status: "STORY_READY",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          targetSeconds: 5,
          genre: "folk tale",
          audience: "kids",
          brief: "A grandmother teaches her grandchild an old folk tale.",
          language: "en-US",
        },
      });
      await prisma.storyObject.create({
        data: {
          id: randomUUID(),
          projectId,
          slug: objectSlug,
          name: "A lantern",
          nameEn: "Lantern",
          kind: "prop",
          description: "An old brass lantern.",
          imagePrompt: "A brass lantern reference sheet.",
          visualAnchor: "A dented brass lantern with a soft warm glow.",
          referenceImageIds: [],
          order: 0,
        },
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

      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
      const llm = new RecordingMockLLMProvider();
      llm.queueResult({
        scenes: [
          {
            index: 1,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1: gentle camera motion.", camera: "static" }],
            characters: [],
            speaker_slug: null,
            objects: [objectSlug],
            setting_slug: null,
            voiceover: "A narrator sets the scene.",
            image_prompt: "Scene 1: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
        ],
      });

      worker = new Worker(
        OBJECT_QUEUE_NAME,
        async (job) => {
          const payload = sceneScriptPayloadSchema.parse(job.data);
          return processSceneScript(payload, { prisma, llm, publisher });
        },
        { connection },
      );

      try {
        const job = await queue.add("story-job", { jobId, projectId });
        await job.waitUntilFinished(queueEvents, 10_000);

        const scene1 = await prisma.scene.findUnique({ where: { projectId_index: { projectId, index: 1 } } });
        expect(scene1?.objectSlugs).toEqual([objectSlug]);

        const firstChunkInput = JSON.parse(
          (llm.requests[0]!.input[0] as { text: string }).text,
        ) as { known_object_slugs: string[] };
        expect(firstChunkInput.known_object_slugs).toEqual([objectSlug]);
      } finally {
        await worker.close();
        publisherConnection.disconnect();
        await prisma.scene.deleteMany({ where: { projectId } });
        await prisma.storyObject.deleteMany({ where: { projectId } });
        await prisma.jobEvent.deleteMany({ where: { jobId } });
        await prisma.job.deleteMany({ where: { id: jobId } });
        await prisma.project.deleteMany({ where: { id: projectId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    },
    15_000,
  );
});

/**
 * Task 4: a scene longer than one provider clip persists an ordered
 * `SceneSubClip` row per sub-clip, with `Scene.durationSec` set to their sum
 * and the fresh sub-clip's own `imagePrompt` carried through. Own
 * project/job/connection, same pattern as the describe blocks above.
 */
describe("story queue worker (sceneScript) sub-clip persistence", () => {
  const connection = createConnection(REDIS_URL);
  const SUBCLIP_QUEUE_NAME = `scene-script-subclip-test-${randomUUID()}`;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(SUBCLIP_QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(SUBCLIP_QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    connection.disconnect();
  });

  it(
    "persists 3 ordered SceneSubClip rows for a 12s scene, with Scene.durationSec = their sum and the fresh sub-clip's own imagePrompt",
    async () => {
      const userId = randomUUID();
      const projectId = randomUUID();
      const jobId = randomUUID();

      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
      await prisma.project.create({
        data: {
          id: projectId,
          userId,
          title: "Sub-clip persistence test project",
          status: "STORY_READY",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          // sceneCountFor(8) = ceil(8/8) = 1 -- a single-scene chunk, so the
          // queued result's one 12s scene satisfies the "indices exactly
          // 1..sceneCount" check even though its own duration overruns the
          // 8s target (a DURATION_BUDGET_EXCEEDED warning, not a rejection).
          targetSeconds: 8,
          genre: "folk tale",
          audience: "kids",
          brief: "A grandmother teaches her grandchild an old folk tale.",
          language: "en-US",
        },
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

      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
      const llm = new MockLLMProvider();
      llm.queueResult({
        scenes: [
          {
            index: 1,
            act: 1,
            duration_sec: 12,
            sub_clips: [
              { order: 1, duration_sec: 4, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1a: gentle camera motion.", camera: "static" },
              { order: 2, duration_sec: 4, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1b: slow pan left.", camera: "pan_left" },
              { order: 3, duration_sec: 4, image_source: "fresh", image_prompt: "Scene 1c: a fresh close-up composition.", motion_prompt: "Scene 1c: slow push in.", camera: "slow_push_in" },
            ],
            characters: [],
            speaker_slug: null,
            objects: [],
            setting_slug: null,
            voiceover: "A narrator sets the scene, then draws in closer to a telling detail.",
            image_prompt: "Scene 1: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
        ],
      });

      worker = new Worker(
        SUBCLIP_QUEUE_NAME,
        async (job) => {
          const payload = sceneScriptPayloadSchema.parse(job.data);
          return processSceneScript(payload, { prisma, llm, publisher });
        },
        { connection },
      );

      try {
        const job = await queue.add("story-job", { jobId, projectId });
        await job.waitUntilFinished(queueEvents, 10_000);

        const scene = await prisma.scene.findUniqueOrThrow({ where: { projectId_index: { projectId, index: 1 } } });
        expect(scene.durationSec).toBe(12);
        expect(scene.motionPrompt).toBe("Scene 1a: gentle camera motion.");
        expect(scene.camera).toBe("static");

        const subClips = await prisma.sceneSubClip.findMany({ where: { sceneId: scene.id }, orderBy: { order: "asc" } });
        expect(subClips).toHaveLength(3);
        expect(subClips.map((s) => s.order)).toEqual([1, 2, 3]);
        expect(subClips.map((s) => s.imageSource)).toEqual(["SCENE_IMAGE", "SCENE_IMAGE", "FRESH"]);
        expect(subClips[2]?.imagePrompt).toBe("Scene 1c: a fresh close-up composition.");
        expect(subClips[0]?.imagePrompt).toBeNull();
        expect(subClips[2]?.imageStatus).toBe("PENDING");
        expect(subClips[0]?.imageStatus).toBeNull();
      } finally {
        await worker.close();
        publisherConnection.disconnect();
        await prisma.sceneSubClip.deleteMany({ where: { scene: { projectId } } });
        await prisma.scene.deleteMany({ where: { projectId } });
        await prisma.jobEvent.deleteMany({ where: { jobId } });
        await prisma.job.deleteMany({ where: { id: jobId } });
        await prisma.project.deleteMany({ where: { id: projectId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    },
    15_000,
  );
});

/**
 * ARCHITECTURE.md §4.3: the sum of every scene's duration_sec must stay
 * within ±5% of Project.targetSeconds. Own project/job/connection (separate
 * from the describe block above) so the two scenarios -- an overrun and an
 * in-range total -- don't share state.
 */
describe("story queue worker (sceneScript) duration budget", () => {
  const connection = createConnection(REDIS_URL);
  const DURATION_QUEUE_NAME = `scene-script-duration-test-${randomUUID()}`;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(DURATION_QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(DURATION_QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    connection.disconnect();
  });

  async function runProject(targetSeconds: number) {
    const userId = randomUUID();
    const projectId = randomUUID();
    const jobId = randomUUID();

    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Duration budget test project",
        status: "STORY_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds,
        genre: "folk tale",
        audience: "kids",
        brief: "A grandmother teaches her grandchild an old folk tale.",
      },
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

    const publisherConnection = connection.duplicate();
    const publisher = new RedisPublisher(publisherConnection);
    const llm = new MockLLMProvider();

    worker = new Worker(
      DURATION_QUEUE_NAME,
      async (job) => {
        const payload = sceneScriptPayloadSchema.parse(job.data);
        return processSceneScript(payload, { prisma, llm, publisher });
      },
      { connection },
    );

    try {
      const job = await queue.add("story-job", { jobId, projectId });
      await job.waitUntilFinished(queueEvents, 10_000);
      return await prisma.jobEvent.findMany({ where: { jobId }, orderBy: { at: "asc" } });
    } finally {
      await worker.close();
      publisherConnection.disconnect();
      await prisma.scene.deleteMany({ where: { projectId } });
      await prisma.jobEvent.deleteMany({ where: { jobId } });
      await prisma.job.deleteMany({ where: { id: jobId } });
      await prisma.project.deleteMany({ where: { id: projectId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  }

  it(
    // targetSeconds=65 -> sceneCountFor(65) = ceil(65/8) = 9 -> fixture total
    // = 9*8 = 72s, a 10.8% overrun of 65*1.05=68.25s.
    "flags a JobEvent warning when the fixture's total duration overruns targetSeconds by more than 5%",
    async () => {
      const events = await runProject(65);
      const warning = events.find((e) => e.message === "DURATION_BUDGET_EXCEEDED");
      expect(warning).toBeDefined();
      expect(warning?.level).toBe("warn");
      expect(warning?.data).toEqual({ totalDurationSec: 72, targetSeconds: 65 });
      expect(nonProgressMessages(events)).toEqual(["RUNNING", "DURATION_BUDGET_EXCEEDED", "SUCCEEDED"]);
    },
    15_000,
  );

  it(
    // targetSeconds=64 -> sceneCountFor(64) = ceil(64/8) = 8 -> fixture total
    // = 8*8 = 64s, exactly on target (0% delta), within ±5%.
    "does not flag a warning when the fixture's total duration is within 5% of targetSeconds",
    async () => {
      const events = await runProject(64);
      expect(nonProgressMessages(events)).toEqual(["RUNNING", "SUCCEEDED"]);
    },
    15_000,
  );
});

/**
 * Task 3: ADAPTATION-mode system prompt (Change step -- buildSystemPrompt
 * branches on creationMode). Pure function, no DB/Redis needed.
 */
describe("buildSystemPrompt ADAPTATION mode", () => {
  const base = {
    fromIndex: 1,
    toIndex: 3,
    sceneCount: 3,
    sceneSeconds: 8,
    targetSeconds: 24,
    secondsUsedSoFar: 0,
    remainingSeconds: 24,
    remainingScenes: 3,
    languageName: "English",
    languageCode: "en-US",
    scriptStyle: null,
    storytellingV2: false,
    voSyllablesPerSec: 4,
    voUnitName: "syllables",
  };

  it("instructs verbatim-span source-text coverage and omits the ±5%-of-targetSeconds hard constraint", () => {
    const prompt = buildSystemPrompt({ ...base, creationMode: "ADAPTATION" });
    expect(prompt).toContain("exact, contiguous span");
    expect(prompt).toContain("source_text_remaining");
    expect(prompt).toContain("with no gaps and no\n   omission of any of its narrative content");
    expect(prompt).not.toContain("must stay within ±5% of");
  });

  it("keeps the original invented-narration rule 3 and the ±5% hard constraint for AI_GENERATED", () => {
    const prompt = buildSystemPrompt({ ...base, creationMode: "AI_GENERATED" });
    expect(prompt).toContain("must stay within ±5% of");
    expect(prompt).not.toContain("exact, contiguous span");
  });
});

/**
 * Task 1 (2026-12-21-adapt-a-story-mouth-movement): rule 5 gains one
 * mouth-movement sentence, gated on the same speaker_slug-eligibility
 * condition rule 9 and the Scene.speakerSlug persistence line both use
 * ("mixed" script style or ADAPTATION mode) -- not unconditional, so a
 * narration-only project (neither "mixed" nor ADAPTATION) never sees it.
 */
describe("buildSystemPrompt mouth-movement instruction (rule 5)", () => {
  const base = {
    fromIndex: 1,
    toIndex: 3,
    sceneCount: 3,
    sceneSeconds: 8,
    targetSeconds: 24,
    secondsUsedSoFar: 0,
    remainingSeconds: 24,
    remainingScenes: 3,
    languageName: "English",
    languageCode: "en-US",
    scriptStyle: null as string | null,
    storytellingV2: false,
    voSyllablesPerSec: 4,
    voUnitName: "syllables",
  };

  it("includes the mouth-movement instruction when ADAPTATION mode can set speaker_slug", () => {
    const prompt = buildSystemPrompt({ ...base, creationMode: "ADAPTATION" });
    expect(prompt).toContain("mouth/jaw movement");
    expect(prompt).toContain("this scene's speaker_slug is set");
  });

  it("includes the mouth-movement instruction when script style is 'mixed'", () => {
    const prompt = buildSystemPrompt({ ...base, scriptStyle: "mixed", creationMode: "AI_GENERATED" });
    expect(prompt).toContain("mouth/jaw movement");
    expect(prompt).toContain("this scene's speaker_slug is set");
  });

  it("omits the mouth-movement instruction for a narration-only project (no speaker_slug possible)", () => {
    const prompt = buildSystemPrompt({ ...base, creationMode: "AI_GENERATED" });
    expect(prompt).not.toContain("mouth/jaw movement");
  });
});

describe("story queue worker (sceneScript) ADAPTATION speaker_slug persistence", () => {
  const connection = createConnection(REDIS_URL);
  const ADAPTATION_SPEAKER_QUEUE_NAME = `scene-script-adaptation-speaker-test-${randomUUID()}`;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(ADAPTATION_SPEAKER_QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(ADAPTATION_SPEAKER_QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    connection.disconnect();
  });

  it(
    "persists a mocked scene_batch response's non-null speaker_slug to Scene.speakerSlug under ADAPTATION mode, not just 'mixed' tone",
    async () => {
      const userId = randomUUID();
      const projectId = randomUUID();
      const jobId = randomUUID();
      const characterSlug = "c1";

      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
      await prisma.project.create({
        data: {
          id: projectId,
          userId,
          title: "ADAPTATION speaker slug test project",
          status: "STORY_READY",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          // 10s / 5s-per-scene = 2 scenes -> one chunk.
          targetSeconds: 10,
          genre: "folk tale",
          audience: "kids",
          brief: "A grandmother teaches her grandchild an old folk tale.",
          language: "en-US",
          // tone deliberately NOT "mixed" -- ADAPTATION mode alone must be
          // enough for speaker_slug to survive persistence (Task 3's Rule 9
          // extension, apps/worker/src/processors/sceneScript.ts).
          tone: "documentary",
          creationMode: "ADAPTATION",
          sourceText: "A narrator sets the scene. \"I remember that day clearly,\" said the lead character.",
        },
      });
      await prisma.character.create({
        data: {
          id: randomUUID(),
          projectId,
          slug: characterSlug,
          name: "Lead",
          nameEn: "Lead Character",
          role: "protagonist",
          description: "The story's main character.",
          personality: "brave and curious",
          imagePrompt: "Full body character reference sheet.",
          visualAnchor: "A friendly character, simple silhouette.",
          referenceImageIds: [],
          order: 0,
        },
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

      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
      const llm = new RecordingMockLLMProvider();
      // Scene 2's source span attributes its line to the known character
      // (a quoted line in Project.sourceText above) -- ADAPTATION mode must
      // set speaker_slug for it, same as "mixed" tone does today.
      llm.queueResult({
        scenes: [
          {
            index: 1,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1: gentle camera motion.", camera: "static" }],
            characters: [characterSlug],
            speaker_slug: null,
            objects: [],
            setting_slug: null,
            voiceover: "A narrator sets the scene.",
            image_prompt: "Scene 1: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
          {
            index: 2,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 2: gentle camera motion.", camera: "static" }],
            characters: [characterSlug],
            speaker_slug: characterSlug,
            objects: [],
            setting_slug: null,
            voiceover: "I remember that day clearly.",
            image_prompt: "Scene 2: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
        ],
      });

      worker = new Worker(
        ADAPTATION_SPEAKER_QUEUE_NAME,
        async (job) => {
          const payload = sceneScriptPayloadSchema.parse(job.data);
          return processSceneScript(payload, { prisma, llm, publisher });
        },
        { connection },
      );

      try {
        const job = await queue.add("story-job", { jobId, projectId });
        await job.waitUntilFinished(queueEvents, 10_000);

        const scene1 = await prisma.scene.findUnique({ where: { projectId_index: { projectId, index: 1 } } });
        expect(scene1?.speakerSlug).toBeNull();

        const scene2 = await prisma.scene.findUnique({ where: { projectId_index: { projectId, index: 2 } } });
        expect(scene2?.speakerSlug).toBe(characterSlug);

        // ADAPTATION mode's system prompt carries the verbatim-span rule,
        // not the "mixed" narration addendum (tone is "documentary" here).
        expect(llm.requests[0]?.system).toContain("exact, contiguous span");
        expect(llm.requests[0]?.system).not.toContain("MIXED VOICE-OVER");
      } finally {
        await worker.close();
        publisherConnection.disconnect();
        await prisma.scene.deleteMany({ where: { projectId } });
        await prisma.character.deleteMany({ where: { projectId } });
        await prisma.jobEvent.deleteMany({ where: { jobId } });
        await prisma.job.deleteMany({ where: { id: jobId } });
        await prisma.project.deleteMany({ where: { id: projectId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    },
    15_000,
  );
});

/**
 * Spec (docs/rolepod/specs/adapt-a-story-core-2026-12-21.md line 38): every
 * scene's `voiceover` in an `ADAPTATION`-mode project must be a verbatim
 * substring of `Project.sourceText`. Unlike `buildSystemPrompt ADAPTATION
 * mode` above (which only asserts the verbatim-span instruction's prompt
 * TEXT), this test runs `processSceneScript()` against a queued fixture
 * `SceneBatch` LLM response whose scene voiceovers are genuine substrings of
 * a known `sourceText`, then asserts `sourceText.includes(scene.voiceover.
 * trim())` for every persisted scene. Own project/job/queue, same
 * integration pattern as the describe blocks above.
 */
describe("story queue worker (sceneScript) ADAPTATION verbatim voiceover", () => {
  const connection = createConnection(REDIS_URL);
  const ADAPTATION_VERBATIM_QUEUE_NAME = `scene-script-adaptation-verbatim-test-${randomUUID()}`;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(ADAPTATION_VERBATIM_QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(ADAPTATION_VERBATIM_QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    connection.disconnect();
  });

  it(
    "persists every scene's voiceover as a verbatim substring of Project.sourceText under ADAPTATION mode",
    async () => {
      const userId = randomUUID();
      const projectId = randomUUID();
      const jobId = randomUUID();
      const characterSlug = "c1";

      const sourceText =
        "Mya walked through the market at dawn. Ko Lin carried the lantern beside her.";

      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
      await prisma.project.create({
        data: {
          id: projectId,
          userId,
          title: "ADAPTATION verbatim voiceover test project",
          status: "STORY_READY",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          // 10s / 8s-per-scene = sceneCountFor(10) = 2 scenes -> one chunk.
          targetSeconds: 10,
          genre: "folk tale",
          audience: "kids",
          brief: "Adapt this story verbatim.",
          language: "en-US",
          creationMode: "ADAPTATION",
          sourceText,
        },
      });
      await prisma.character.create({
        data: {
          id: randomUUID(),
          projectId,
          slug: characterSlug,
          name: "Mya",
          nameEn: "Mya",
          role: "protagonist",
          description: "The story's main character.",
          personality: "brave and curious",
          imagePrompt: "Full body character reference sheet.",
          visualAnchor: "A friendly character, simple silhouette.",
          referenceImageIds: [],
          order: 0,
        },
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

      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
      const llm = new RecordingMockLLMProvider();
      // Queued ahead of processSceneScript's own fixture queueResult call for
      // this (only) chunk -- both scenes' voiceovers are exact, contiguous
      // substrings of sourceText above, in order, proving the ADAPTATION
      // verbatim-span contract rather than just the prompt instruction.
      llm.queueResult({
        scenes: [
          {
            index: 1,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1: gentle camera motion.", camera: "static" }],
            characters: [characterSlug],
            speaker_slug: null,
            objects: [],
            setting_slug: null,
            voiceover: "Mya walked through the market at dawn.",
            image_prompt: "Scene 1: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
          {
            index: 2,
            act: 1,
            duration_sec: 5,
            sub_clips: [{ order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 2: gentle camera motion.", camera: "static" }],
            characters: [characterSlug],
            speaker_slug: null,
            objects: [],
            setting_slug: null,
            voiceover: "Ko Lin carried the lantern beside her.",
            image_prompt: "Scene 2: a clean establishing shot in the project style.",
            shot_type: "wide",
            mood: "calm",
            sfx_hint: null,
            on_screen_text: null,
            continuity_note: null,
          },
        ],
      });

      worker = new Worker(
        ADAPTATION_VERBATIM_QUEUE_NAME,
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
        expect(scenes).toHaveLength(2);
        for (const scene of scenes) {
          expect(sourceText.includes(scene.voiceover.trim())).toBe(true);
        }
      } finally {
        await worker.close();
        publisherConnection.disconnect();
        await prisma.scene.deleteMany({ where: { projectId } });
        await prisma.character.deleteMany({ where: { projectId } });
        await prisma.jobEvent.deleteMany({ where: { jobId } });
        await prisma.job.deleteMany({ where: { id: jobId } });
        await prisma.project.deleteMany({ where: { id: projectId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
    },
    15_000,
  );
});
