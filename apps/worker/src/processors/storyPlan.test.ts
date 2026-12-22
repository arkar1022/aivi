import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Queue, QueueEvents, Worker } from "bullmq";
import { MockLLMProvider, MockModerationProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher, projectEventsChannel } from "../lib/redisPubSub";
import { storyPlanPayloadSchema, processStoryPlan, buildSystemPrompt } from "./storyPlan";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
// A test-only BullMQ queue name, distinct from the real "story" queue
// `mockStoryPlan.test.ts` already uses: vitest runs test files concurrently
// against the same live Redis, and two files' Workers on one queue name
// race each other's jobs. Behavior under test (a worker invoking
// `processStoryPlan` on a job payload) doesn't depend on the queue's name.
const QUEUE_NAME = `story-plan-test-${randomUUID()}`;

/**
 * Pure unit tests on `buildSystemPrompt` (Task 2: Adapt-a-Story extraction
 * mode + the ethnicity-consistency fix) -- no DB/Redis needed, unlike the
 * integration suite below.
 */
describe("buildSystemPrompt", () => {
  const baseParams = {
    targetSeconds: 60,
    sceneCount: 8,
    sceneSeconds: 8,
    maxCharacters: 10,
    audience: "kids",
  };

  it("ADAPTATION mode: extracts every character from source_text, with no 2+ scenes / count-ceiling filter", () => {
    const system = buildSystemPrompt({
      ...baseParams,
      languageName: "Burmese",
      languageCode: "my-MM",
      creationMode: "ADAPTATION",
    });

    expect(system).toContain("source_text");
    expect(system).toContain("Extract every character mentioned in <source_text>, missing none and");
    expect(system).toContain("inventing none");
    // The AI_GENERATED invent-and-filter framing must not leak into
    // ADAPTATION mode's rule 3.
    expect(system).not.toContain("who appear in 2+ scenes or drive the plot");
    expect(system).not.toContain("Create at most 10 MAIN characters");
  });

  it("includes the ethnicity/region visual_anchor instruction for a my-MM project in both AI_GENERATED and ADAPTATION modes", () => {
    const ethnicityInstruction =
      "visual_anchor must state the character's visible ethnicity/region\n   appearance explicitly (for example, Burmese/Southeast Asian appearance for\n   a my-MM story) -- this applies in both modes.";

    const aiGenerated = buildSystemPrompt({
      ...baseParams,
      languageName: "Burmese",
      languageCode: "my-MM",
      creationMode: "AI_GENERATED",
    });
    expect(aiGenerated).toContain(ethnicityInstruction);

    const adaptation = buildSystemPrompt({
      ...baseParams,
      languageName: "Burmese",
      languageCode: "my-MM",
      creationMode: "ADAPTATION",
    });
    expect(adaptation).toContain(ethnicityInstruction);
  });
});

/**
 * Integration test against live Postgres + Redis (same style as the M1
 * placeholder's `mockStoryPlan.test.ts`), now exercising the real STORY_PLAN
 * processor: AGENT_PROMPTS.md §2 prompt build, schema validation/repair,
 * `Project.story`/`status`/`Character` persistence.
 */
describe("story queue worker (storyPlan)", () => {
  const connection = createConnection(REDIS_URL);
  let userId: string;
  let projectId: string;
  let jobId: string;
  let refImageIds: string[];
  let queue: Queue;
  let worker: Worker;
  let queueEvents: QueueEvents;

  beforeAll(async () => {
    userId = randomUUID();
    projectId = randomUUID();
    jobId = randomUUID();
    refImageIds = [randomUUID(), randomUUID()];

    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.test` },
    });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 2 integration test project",
        status: "DRAFT",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 60,
        genre: "folk tale",
        audience: "kids",
        brief: "A grandmother teaches her grandchild an old folk tale.",
      },
    });
    await prisma.referenceImage.createMany({
      data: refImageIds.map((id, index) => ({
        id,
        projectId,
        storageKey: `projects/${projectId}/uploads/ref-${index}.png`,
        tag: index === 0 ? "CHARACTER" : "STYLE",
        width: 512,
        height: 512,
      })),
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

    queue = new Queue(QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(QUEUE_NAME, { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();
  });

  afterAll(async () => {
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.storyObject.deleteMany({ where: { projectId } });
    await prisma.jobEvent.deleteMany({ where: { jobId } });
    await prisma.job.deleteMany({ where: { id: jobId } });
    await prisma.referenceImage.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("builds the story plan, persists Character rows + Project.story/status, and writes RUNNING/SUCCEEDED JobEvents", async () => {
    const publisher = new RedisPublisher(connection.duplicate());
    const llm = new MockLLMProvider();
    // Non-regression: an unflagged (default-mock) moderation result still
    // proceeds to generate the story exactly as before Task 3's gate.
    const moderation = new MockModerationProvider();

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
      QUEUE_NAME,
      async (job) => {
        const payload = storyPlanPayloadSchema.parse(job.data);
        return processStoryPlan(payload, { prisma, llm, publisher, moderation });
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

      const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
      expect(project.status).toBe("STORY_READY");
      expect(project.story).toBeTruthy();

      const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
      expect(jobRow.status).toBe("SUCCEEDED");
      expect(jobRow.startedAt).toBeInstanceOf(Date);
      expect(jobRow.finishedAt).toBeInstanceOf(Date);

      const characters = await prisma.character.findMany({ where: { projectId }, orderBy: { order: "asc" } });
      expect(characters).toHaveLength(2);
      expect(characters.map((c) => c.slug)).toEqual(["c1", "c2"]);
      const [c1, c2] = characters;
      expect(c1?.role).toBe("protagonist");
      expect(c1?.nameEn).toBe("Lead Character");
      expect(c1?.referenceImageIds).toEqual([refImageIds[0]]);
      expect(c2?.referenceImageIds).toEqual([]);

      // The default fixture (`buildFixtureStoryPlan`) returns `objects: []`,
      // so the default mock-mode path persists zero StoryObject rows.
      const objects = await prisma.storyObject.findMany({ where: { projectId } });
      expect(objects).toHaveLength(0);

      // Clean up so the FAILED-path test below can assert zero Character
      // rows created from its own (failed) job, in isolation from this run.
      await prisma.character.deleteMany({ where: { projectId } });
    } finally {
      await subscriber.unsubscribe();
      await subscriber.quit();
      // Close this test's worker immediately rather than waiting for
      // afterAll: a worker left open would otherwise race the next test's
      // own worker for jobs added to the same QUEUE_NAME queue.
      await worker.close();
    }
  }, 15_000);

  it("persists 2 StoryObject rows in o1, o2 order with nameEn/kind/order mapped, from a queued LLM result carrying objects", async () => {
    const publisher = new RedisPublisher(connection.duplicate());
    const llm = new MockLLMProvider();
    const moderation = new MockModerationProvider();

    // Queued ahead of processStoryPlan's own fixture queueResult call, so the
    // mock's FIFO resultQueue serves this one first (same pattern
    // sceneScript.test.ts uses to override the processor's own fixture).
    llm.queueResult({
      title: "ရွာလေးရဲ့ ပုံပြင်",
      title_en: "A folk tale",
      logline: "A grandmother teaches her grandchild an old folk tale.",
      synopsis: "A longer synopsis of the story.",
      style_block: "2D cartoon, consistent palette and lighting, warm mood.",
      characters: [
        {
          slug: "c1",
          name: "ဇာတ်ဆောင်",
          name_en: "Lead Character",
          role: "protagonist",
          description: "The story's main character.",
          personality: "brave and curious",
          visual_anchor: "A kids-friendly character, simple silhouette, bright clothing.",
          image_prompt: "Full body character reference sheet, front-facing neutral pose.",
          reference_image_ids: [],
          voice_hint: null,
        },
      ],
      objects: [
        {
          slug: "o1",
          name: "ရွှေနောက်ခံ",
          name_en: "Golden shrine",
          kind: "building",
          description: "A small gilded shrine at the village edge.",
          visual_anchor: "Golden pagoda-style shrine with red pillars and bells, slightly weathered.",
          image_prompt: "Object reference sheet of a small gilded village shrine, plain background.",
          reference_image_ids: [],
        },
        {
          slug: "o2",
          name: "လှေငယ်",
          name_en: "Family boat",
          kind: "vehicle",
          description: "A small wooden rowboat the family uses to cross the river.",
          visual_anchor: "Weathered wooden rowboat, faded blue paint, single oar, consistent across scenes.",
          image_prompt: "Object reference sheet of a small wooden rowboat, plain background.",
          reference_image_ids: [],
        },
      ],
      settings: [{ slug: "s1", name: "Main setting", description_en: "The story's primary setting." }],
      // targetSeconds=60 -> sceneCountFor(60) = ceil(60/8) = 8 (Phase 3's
      // 8s-average scene count, not the old 5s-average 12).
      acts: [{ act: 1, title: "Act 1", summary: "The whole story.", scene_start: 1, scene_end: 8 }],
    });

    const subscriber = connection.duplicate();
    await subscriber.subscribe(projectEventsChannel(projectId));
    const gotMessage = new Promise<void>((resolve) => {
      subscriber.on("message", () => resolve());
    });

    const objWorker = new Worker(
      QUEUE_NAME,
      async (job) => {
        const payload = storyPlanPayloadSchema.parse(job.data);
        return processStoryPlan(payload, { prisma, llm, publisher, moderation });
      },
      { connection },
    );

    try {
      const objJobId = randomUUID();
      await prisma.job.create({
        data: {
          id: objJobId,
          projectId,
          type: "STORY_PLAN",
          status: "QUEUED",
          maxAttempts: 3,
          idempotencyKey: `test-${objJobId}`,
        },
      });

      const job = await queue.add("story-job-objects", { jobId: objJobId, projectId });
      await job.waitUntilFinished(queueEvents, 10_000);
      await gotMessage;

      const objects = await prisma.storyObject.findMany({ where: { projectId }, orderBy: { order: "asc" } });
      expect(objects).toHaveLength(2);
      expect(objects.map((o) => o.slug)).toEqual(["o1", "o2"]);
      const [o1, o2] = objects;
      expect(o1?.nameEn).toBe("Golden shrine");
      expect(o1?.kind).toBe("building");
      expect(o1?.order).toBe(0);
      expect(o2?.nameEn).toBe("Family boat");
      expect(o2?.kind).toBe("vehicle");
      expect(o2?.order).toBe(1);

      await prisma.storyObject.deleteMany({ where: { projectId } });
      await prisma.character.deleteMany({ where: { projectId } });
      await prisma.jobEvent.deleteMany({ where: { jobId: objJobId } });
      await prisma.job.deleteMany({ where: { id: objJobId } });
    } finally {
      await subscriber.unsubscribe();
      await subscriber.quit();
      await objWorker.close();
    }
  }, 15_000);

  it("writes RUNNING then FAILED JobEvents, publishes FAILED, and creates no Character rows on a thrown ProviderError", async () => {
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
    // Not OUTPUT_INVALID: that code is `callWithRepair`'s own one-shot
    // repair-retry trigger, which would otherwise succeed on its second
    // call using the fixture `processStoryPlan` queues internally -- this
    // asserts the FAILED path for a non-repairable provider error instead.
    llm.queueError("PROVIDER_UNAVAILABLE", "mock provider failure");
    const moderation = new MockModerationProvider();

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
      QUEUE_NAME,
      async (job) => {
        const payload = storyPlanPayloadSchema.parse(job.data);
        return processStoryPlan(payload, { prisma, llm, publisher, moderation });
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

      const characters = await prisma.character.findMany({ where: { projectId } });
      expect(characters).toHaveLength(0);

      const failJobRow = await prisma.job.findUniqueOrThrow({ where: { id: failJobId } });
      expect(failJobRow.status).toBe("FAILED");
      expect(failJobRow.finishedAt).toBeInstanceOf(Date);
      expect(failJobRow.errorCode).toBe("PROVIDER_UNAVAILABLE");
      expect(failJobRow.errorMessage).toBeTruthy();
    } finally {
      await subscriber.unsubscribe();
      await subscriber.quit();
      await failWorker.close();
      await prisma.jobEvent.deleteMany({ where: { jobId: failJobId } });
      await prisma.job.deleteMany({ where: { id: failJobId } });
    }
  }, 15_000);

  it("ARCHITECTURE.md §12: a flagged moderation result writes RUNNING/MODERATION_BLOCKED/FAILED JobEvents, sets Job.status FAILED with errorCode BAD_INPUT, publishes FAILED, creates no Character rows, and never reaches the LLM call", async () => {
    const modJobId = randomUUID();
    await prisma.job.create({
      data: {
        id: modJobId,
        projectId,
        type: "STORY_PLAN",
        status: "QUEUED",
        maxAttempts: 3,
        idempotencyKey: `test-${modJobId}`,
      },
    });

    const publisher = new RedisPublisher(connection.duplicate());
    const llm = new MockLLMProvider();
    // Forced flagged -- proves the gate blocks before any LLM call: if the
    // processor ever reached `llm.json`, there is no fixture queued here,
    // so MockLLMProvider would throw its own "no result queued" error
    // instead of the moderation-gate's BAD_INPUT ProviderError.
    const moderation = new MockModerationProvider({
      forceResult: { flagged: true, categories: ["sexual/minors", "violence"] },
    });

    const subscriber = connection.duplicate();
    await subscriber.subscribe(projectEventsChannel(projectId));
    const received: unknown[] = [];
    const gotMessage = new Promise<void>((resolve) => {
      subscriber.on("message", (_channel, message) => {
        received.push(JSON.parse(message));
        resolve();
      });
    });

    const modWorker = new Worker(
      QUEUE_NAME,
      async (job) => {
        const payload = storyPlanPayloadSchema.parse(job.data);
        return processStoryPlan(payload, { prisma, llm, publisher, moderation });
      },
      { connection },
    );

    try {
      const job = await queue.add("story-job-moderation-blocked", { jobId: modJobId, projectId });
      await expect(job.waitUntilFinished(queueEvents, 10_000)).rejects.toThrow();
      await gotMessage;

      const events = await prisma.jobEvent.findMany({
        where: { jobId: modJobId },
        orderBy: { at: "asc" },
      });
      expect(events.map((e) => e.message)).toEqual(["RUNNING", "MODERATION_BLOCKED", "FAILED"]);
      const blockedEvent = events.find((e) => e.message === "MODERATION_BLOCKED");
      expect(blockedEvent?.data).toEqual({ categories: ["sexual/minors", "violence"] });

      expect(received).toEqual([{ projectId, type: "STORY_PLAN", status: "FAILED" }]);

      const characters = await prisma.character.findMany({ where: { projectId } });
      expect(characters).toHaveLength(0);

      const modJobRow = await prisma.job.findUniqueOrThrow({ where: { id: modJobId } });
      expect(modJobRow.status).toBe("FAILED");
      expect(modJobRow.finishedAt).toBeInstanceOf(Date);
      expect(modJobRow.errorCode).toBe("BAD_INPUT");
      expect(modJobRow.errorMessage).toBeTruthy();
    } finally {
      await subscriber.unsubscribe();
      await subscriber.quit();
      await modWorker.close();
      await prisma.jobEvent.deleteMany({ where: { jobId: modJobId } });
      await prisma.job.deleteMany({ where: { id: modJobId } });
    }
  }, 15_000);
});

/**
 * Spec (docs/rolepod/specs/adapt-a-story-core-2026-12-21.md line 37): a
 * project created with `creationMode: ADAPTATION` and a pasted multi-
 * paragraph story must produce `Character`/`StoryObject` rows covering every
 * named character and every object mentioned 2+ times in the source text,
 * with none missing. Unlike `buildSystemPrompt`'s ADAPTATION tests above
 * (which only assert the extraction instruction's prompt TEXT), this test
 * runs `processStoryPlan()` end-to-end against a queued fixture `StoryPlan`
 * LLM response naming every character/object the fixture source text
 * contains, and asserts the persisted rows actually cover all of them. Own
 * project/job/queue, same integration pattern as the describe blocks above.
 */
describe("story queue worker (storyPlan) ADAPTATION character/object extraction fixture", () => {
  const connection = createConnection(REDIS_URL);
  const ADAPTATION_QUEUE_NAME = `story-plan-adaptation-test-${randomUUID()}`;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(ADAPTATION_QUEUE_NAME, { connection });
    queueEvents = new QueueEvents(ADAPTATION_QUEUE_NAME, { connection: createConnection(REDIS_URL) });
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
    "persists a Character row for every named character (Mya, Ko Lin, Hla Hla) and a StoryObject row for every object mentioned 2+ times (brass lantern, wooden boat) in a multi-paragraph ADAPTATION source story, with none missing",
    async () => {
      const userId = randomUUID();
      const projectId = randomUUID();
      const jobId = randomUUID();

      // Multi-paragraph fixture story: 3 named characters (Mya, Ko Lin, Hla
      // Hla) and 2 recurring objects, each named 2+ times (the brass
      // lantern, the wooden boat).
      const sourceText = `Mya walked through the old river market at dawn with her brother Ko Lin,
carrying her grandmother's brass lantern to light the stalls still in shadow.

Ko Lin's friend Hla Hla was waiting by the dock, standing beside the family's
wooden boat that had carried three generations of fishermen.

That evening, Mya hung the brass lantern on the wooden boat's bow, and the
three of them rowed home together under the stars.`;

      await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
      await prisma.project.create({
        data: {
          id: projectId,
          userId,
          title: "ADAPTATION extraction fixture test project",
          status: "DRAFT",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          targetSeconds: 60,
          genre: "folk tale",
          audience: "kids",
          brief: "Adapt this story verbatim.",
          creationMode: "ADAPTATION",
          sourceText,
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

      const publisherConnection = connection.duplicate();
      const publisher = new RedisPublisher(publisherConnection);
      const llm = new MockLLMProvider();
      const moderation = new MockModerationProvider();

      // Queued ahead of processStoryPlan's own fixture queueResult call, so
      // the mock's FIFO resultQueue serves this one first -- names every
      // character and recurring object the fixture source text above
      // contains, standing in for the real extraction LLM call.
      llm.queueResult({
        title: "မြစ်ဘေး စျေးရပ်ကွက်",
        title_en: "By the River Market",
        logline: "Three friends share a lantern-lit evening by the river.",
        synopsis: "A family story of Mya, Ko Lin and Hla Hla by the river market.",
        style_block: "2D cartoon, consistent palette and lighting, warm mood.",
        characters: [
          {
            slug: "c1",
            name: "မျှာ",
            name_en: "Mya",
            role: "protagonist",
            description: "A girl who carries her grandmother's lantern through the market.",
            personality: "brave and curious",
            visual_anchor: "A kids-friendly Burmese girl, simple silhouette, bright longyi.",
            image_prompt: "Full body character reference sheet, front-facing neutral pose.",
            reference_image_ids: [],
            voice_hint: null,
          },
          {
            slug: "c2",
            name: "ကိုလင်း",
            name_en: "Ko Lin",
            role: "supporting",
            description: "Mya's brother, who walks with her to the market.",
            personality: "loyal and steady",
            visual_anchor: "A kids-friendly Burmese boy, simple silhouette, bright clothing.",
            image_prompt: "Full body character reference sheet, front-facing neutral pose.",
            reference_image_ids: [],
            voice_hint: null,
          },
          {
            slug: "c3",
            name: "လှလှ",
            name_en: "Hla Hla",
            role: "supporting",
            description: "Ko Lin's friend, waiting by the dock with the family's boat.",
            personality: "cheerful and patient",
            visual_anchor: "A kids-friendly Burmese girl, simple silhouette, patterned clothing.",
            image_prompt: "Full body character reference sheet, front-facing neutral pose.",
            reference_image_ids: [],
            voice_hint: null,
          },
        ],
        objects: [
          {
            slug: "o1",
            name: "ကြေးနီ မီးအိမ်",
            name_en: "Brass lantern",
            kind: "prop",
            description: "The grandmother's brass lantern, carried through the market and hung on the boat.",
            visual_anchor: "Weathered brass lantern with a warm glow, consistent across every scene.",
            image_prompt: "Object reference sheet of a weathered brass lantern, plain background.",
            reference_image_ids: [],
          },
          {
            slug: "o2",
            name: "သစ်သား လှေ",
            name_en: "Wooden boat",
            kind: "vehicle",
            description: "The family's wooden boat, used by three generations of fishermen.",
            visual_anchor: "Weathered wooden rowboat, faded paint, consistent across every scene.",
            image_prompt: "Object reference sheet of a weathered wooden rowboat, plain background.",
            reference_image_ids: [],
          },
        ],
        settings: [{ slug: "s1", name: "River market", description_en: "A riverside market at dawn." }],
        acts: [{ act: 1, title: "Act 1", summary: "The whole story.", scene_start: 1, scene_end: 8 }],
      });

      worker = new Worker(
        ADAPTATION_QUEUE_NAME,
        async (job) => {
          const payload = storyPlanPayloadSchema.parse(job.data);
          return processStoryPlan(payload, { prisma, llm, publisher, moderation });
        },
        { connection },
      );

      try {
        const job = await queue.add("story-job", { jobId, projectId });
        await job.waitUntilFinished(queueEvents, 10_000);

        const characters = await prisma.character.findMany({ where: { projectId }, orderBy: { order: "asc" } });
        expect(characters.map((c) => c.nameEn)).toEqual(["Mya", "Ko Lin", "Hla Hla"]);

        const objects = await prisma.storyObject.findMany({ where: { projectId }, orderBy: { order: "asc" } });
        expect(objects.map((o) => o.nameEn)).toEqual(["Brass lantern", "Wooden boat"]);
      } finally {
        await worker.close();
        publisherConnection.disconnect();
        await prisma.character.deleteMany({ where: { projectId } });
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
