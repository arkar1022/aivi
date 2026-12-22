import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { NextRequest } from "next/server";
import { Queue, QueueEvents, Worker } from "bullmq";
import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { MockImageProvider, MockLLMProvider, MockVideoProvider, renderKenBurns, styleModes } from "@storyreel/core";
import { prisma } from "@storyreel/db";
// Real Task 4 worker pieces — subpath imports (not the `@storyreel/worker`
// package root, whose `main` boots process-level workers on import).
import { createConnection } from "@storyreel/worker/src/queues";
import { RedisPublisher, projectEventsChannel } from "@storyreel/worker/src/lib/redisPubSub";
import { storyPlanPayloadSchema, processStoryPlan } from "@storyreel/worker/src/processors/storyPlan";
import { characterImagePayloadSchema, processCharacterImage } from "@storyreel/worker/src/processors/characterImage";
import { sceneImagePayloadSchema, processSceneImage } from "@storyreel/worker/src/processors/sceneImage";
import { ttsFitCheckPayloadSchema, processTtsFitCheck } from "@storyreel/worker/src/processors/ttsFitCheck";
import { videoClipPayloadSchema, processVideoClip } from "@storyreel/worker/src/processors/videoClip";
import { createS3Client, s3Bucket, putObject } from "@storyreel/worker/src/lib/s3";

import { POST as createProject } from "./route";
import { GET as getProject, PATCH as patchProject } from "./[id]/route";
import { GET as getEstimate } from "./[id]/estimate/route";
import { POST as presignReference } from "./[id]/references/route";
import { POST as generateStory } from "./[id]/story/generate/route";
import { POST as generateScenes } from "./[id]/scenes/generate/route";
import { POST as generateCharacters } from "./[id]/characters/generate/route";
import { POST as runScenes } from "./[id]/scenes/run/route";
import { GET as subscribeEvents } from "./[id]/events/route";
import { POST as approveStory } from "../../../app/projects/[id]/story/approve/route";
import { POST as approveScenes } from "../../../app/projects/[id]/scenes/approve/route";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// no package here loads a .env for S3_* the way @prisma/client auto-loads
// packages/db/.env for DATABASE_URL, and the brief's own Command never
// prefixes env vars. Set only if the environment hasn't already.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";
process.env.MOCK_PROVIDERS ??= "true";

// An 8x8 solid-color PNG, base64-encoded -- a real, decodable image, unlike
// `MockImageProvider`'s own plain-text fixture bytes (see the spy below;
// same technique as apps/worker/src/processors/characterImage.test.ts).
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

vi.mock("../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration tests against live Postgres + Redis (brief's
 * Command: `docker compose ... up -d postgres redis minio && ...pnpm
 * --filter @storyreel/web test`). Covers: 401 on an unauthenticated
 * protected route, project creation persisted to Postgres, a references
 * presign call, and the full enqueue -> real worker -> JobEvent -> SSE
 * pub/sub round trip for story:generate.
 */
describe("apps/web projects API routes", () => {
  const connection = createConnection(REDIS_URL);
  let userId: string;
  let projectId: string;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let worker: Worker;
  let characterImageQueue: Queue;
  let characterImageQueueEvents: QueueEvents;
  let characterImageWorker: Worker;
  let sceneImageQueue: Queue;
  let sceneImageQueueEvents: QueueEvents;
  let sceneImageWorker: Worker;
  let ttsQueue: Queue;
  let ttsQueueEvents: QueueEvents;
  let ttsWorker: Worker;
  let videoQueue: Queue;
  let videoQueueEvents: QueueEvents;
  let videoWorker: Worker;
  let generateImageSpy: MockInstance;
  let generateVideoSpy: MockInstance;
  let s3: S3Client;

  beforeAll(async () => {
    generateImageSpy = vi.spyOn(MockImageProvider.prototype, "generate").mockImplementation(async (req) => ({
      image: FIXTURE_PNG,
      mime: "image/png",
      meta: { mock: true, prompt: req.prompt },
      costUsd: 0.01,
    }));
    // A real, ffprobe-decodable MP4 (unlike MockVideoProvider's own
    // plain-text fixture bytes) -- same "spy returns real bytes" technique
    // as `generateImageSpy` above, see apps/worker's videoClip.test.ts.
    const realClipVideo = await renderKenBurns(FIXTURE_PNG, { durationSec: 5, width: 64, height: 64 });
    generateVideoSpy = vi.spyOn(MockVideoProvider.prototype, "generate").mockImplementation(async (req) => ({
      video: realClipVideo,
      seed: req.seed ?? 42,
      meta: { mock: true, prompt: req.prompt },
      costUsd: 0.02,
    }));
    s3 = createS3Client();
    userId = randomUUID();
    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.test`, role: "USER" },
    });

    queue = new Queue("story", { connection });
    queueEvents = new QueueEvents("story", { connection: createConnection(REDIS_URL) });
    await queueEvents.waitUntilReady();

    worker = new Worker(
      "story",
      async (job) => {
        const type = (job.data as { type?: string }).type;
        if (type === "SCENE_SCRIPT") {
          // Out of this describe block's scope (scenes/generate's own
          // "it"s below enqueue but don't wait on the real worker) --
          // a no-op keeps this shared worker from throwing on a type it
          // doesn't otherwise handle.
          return undefined;
        }
        const payload = storyPlanPayloadSchema.parse(job.data);
        // processStoryPlan queues its own MockLLMProvider fixture from the
        // request's own input (MOCK_PROVIDERS=true for all of M2) -- unlike
        // M1's placeholder, no `llm.queueResult()` call is needed here.
        const llm = new MockLLMProvider();
        const publisher = new RedisPublisher(connection.duplicate());
        return processStoryPlan(payload, { prisma, llm, publisher });
      },
      { connection },
    );

    characterImageQueue = new Queue("character-image", { connection });
    characterImageQueueEvents = new QueueEvents("character-image", { connection: createConnection(REDIS_URL) });
    await characterImageQueueEvents.waitUntilReady();

    characterImageWorker = new Worker(
      "character-image",
      async (job) => {
        const payload = characterImagePayloadSchema.parse(job.data);
        const publisher = new RedisPublisher(connection.duplicate());
        return processCharacterImage(payload, { prisma, publisher, s3 });
      },
      { connection },
    );

    sceneImageQueue = new Queue("scene-image", { connection });
    sceneImageQueueEvents = new QueueEvents("scene-image", { connection: createConnection(REDIS_URL) });
    await sceneImageQueueEvents.waitUntilReady();

    sceneImageWorker = new Worker(
      "scene-image",
      async (job) => {
        const payload = sceneImagePayloadSchema.parse(job.data);
        const publisher = new RedisPublisher(connection.duplicate());
        return processSceneImage(payload, { prisma, publisher, s3 });
      },
      { connection },
    );

    ttsQueue = new Queue("tts", { connection });
    ttsQueueEvents = new QueueEvents("tts", { connection: createConnection(REDIS_URL) });
    await ttsQueueEvents.waitUntilReady();

    ttsWorker = new Worker(
      "tts",
      async (job) => {
        const payload = ttsFitCheckPayloadSchema.parse(job.data);
        const publisher = new RedisPublisher(connection.duplicate());
        return processTtsFitCheck(payload, { prisma, publisher, s3 });
      },
      { connection },
    );

    videoQueue = new Queue("video", { connection });
    videoQueueEvents = new QueueEvents("video", { connection: createConnection(REDIS_URL) });
    await videoQueueEvents.waitUntilReady();

    videoWorker = new Worker(
      "video",
      async (job) => {
        const payload = videoClipPayloadSchema.parse(job.data);
        const publisher = new RedisPublisher(connection.duplicate());
        return processVideoClip(payload, { prisma, publisher, s3 });
      },
      { connection },
    );
  });

  afterAll(async () => {
    generateImageSpy.mockRestore();
    generateVideoSpy.mockRestore();
    await worker?.close();
    await queueEvents.close();
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close();
    await characterImageWorker?.close();
    await characterImageQueueEvents?.close();
    await characterImageQueue?.obliterate({ force: true }).catch(() => {});
    await characterImageQueue?.close();
    await sceneImageWorker?.close();
    await sceneImageQueueEvents?.close();
    await sceneImageQueue?.obliterate({ force: true }).catch(() => {});
    await sceneImageQueue?.close();
    await ttsWorker?.close();
    await ttsQueueEvents?.close();
    await ttsQueue?.obliterate({ force: true }).catch(() => {});
    await ttsQueue?.close();
    await videoWorker?.close();
    await videoQueueEvents?.close();
    await videoQueue?.obliterate({ force: true }).catch(() => {});
    await videoQueue?.close();
    if (projectId) {
      await prisma.asset.deleteMany({ where: { projectId } });
      await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
      await prisma.job.deleteMany({ where: { projectId } });
      // scenes:run tests below persist real Scene rows (FK-restricted on
      // Project) -- clear them before the character/project deletes.
      await prisma.scene.deleteMany({ where: { projectId } });
      // processStoryPlan persists Character rows (FK-restricted on
      // Project) -- clear them before the project delete below.
      await prisma.character.deleteMany({ where: { projectId } });
      // The references test below now persists a real ReferenceImage row
      // (FK-restricted on Project too) -- clear it before the project delete.
      await prisma.referenceImage.deleteMany({ where: { projectId } });
      await prisma.project.deleteMany({ where: { id: projectId } });
    }
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("rejects an unauthenticated POST /api/projects with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({ title: "x" }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(401);
  });

  it("returns 429 RATE_LIMITED and creates no Project once the projects/day limit is reached (Task 2)", async () => {
    const rateLimitedUserId = randomUUID();
    await prisma.user.create({
      data: { id: rateLimitedUserId, email: `${rateLimitedUserId}@example.test`, role: "USER" },
    });
    mockAuth.mockResolvedValue({ user: { id: rateLimitedUserId, role: "USER" } } as never);

    const createdProjectIds: string[] = [];
    try {
      function makeCreateReq(): NextRequest {
        return new NextRequest("http://localhost/api/projects", {
          method: "POST",
          body: JSON.stringify({
            title: "Task 2 rate limit project",
            layout: "LANDSCAPE",
            style: "2D cartoon",
            targetSeconds: 30,
            genre: "folk tale",
            audience: "kids",
            brief: "A test brief",
          }),
          headers: { "content-type": "application/json" },
        });
      }

      // Default limit is 10/day -- the first 10 requests for this fresh
      // user (today's real UTC date -- the route itself calls
      // `checkProjectsPerDay` with no `now` override, see rateLimit.ts) must
      // all succeed.
      for (let i = 0; i < 10; i++) {
        const res = await createProject(makeCreateReq());
        expect(res.status).toBe(201);
        const body = await res.json();
        createdProjectIds.push(body.project.id);
      }

      // The 11th request the same UTC day is blocked.
      const blockedRes = await createProject(makeCreateReq());
      expect(blockedRes.status).toBe(429);
      const blockedBody = await blockedRes.json();
      expect(blockedBody.error).toBe("RATE_LIMITED");
      expect(blockedBody.reason).toBe("projects_per_day");

      const count = await prisma.project.count({ where: { userId: rateLimitedUserId } });
      expect(count).toBe(10);
    } finally {
      await prisma.project.deleteMany({ where: { id: { in: createdProjectIds } } });
      await prisma.user.deleteMany({ where: { id: rateLimitedUserId } });
    }
  });

  it("creates a project row in Postgres for an authenticated request", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Task 5 integration project",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    projectId = body.project.id;

    const row = await prisma.project.findUnique({ where: { id: projectId } });
    expect(row).not.toBeNull();
    expect(row?.userId).toBe(userId);
    expect(row?.status).toBe("DRAFT");
  });

  it("omitting creationMode/styleMode defaults to AI_GENERATED/REALISTIC (Task 1)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Task 1 default creationMode/styleMode project",
        layout: "LANDSCAPE",
        style: "",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(201);
    const body = await res.json();

    try {
      const row = await prisma.project.findUniqueOrThrow({ where: { id: body.project.id } });
      expect(row.creationMode).toBe("AI_GENERATED");
      expect(row.styleMode).toBe("REALISTIC");
      expect(row.style).toBe(styleModes.REALISTIC);
    } finally {
      await prisma.project.deleteMany({ where: { id: body.project.id } });
    }
  });

  it("creating a project with styleMode CARTOON and empty style persists the cartoon baseline (Task 1)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Task 1 cartoon styleMode project",
        layout: "LANDSCAPE",
        style: "",
        styleMode: "CARTOON",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(201);
    const body = await res.json();

    try {
      const row = await prisma.project.findUniqueOrThrow({ where: { id: body.project.id } });
      expect(row.styleMode).toBe("CARTOON");
      expect(row.style).toBe(styleModes.CARTOON);
    } finally {
      await prisma.project.deleteMany({ where: { id: body.project.id } });
    }
  });

  it("creating a project with styleMode CUSTOM and a caller-supplied style persists that text unchanged (Task 1)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const customStyle = "A hand-painted watercolor style with soft pastel edges.";

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Task 1 custom styleMode project",
        layout: "LANDSCAPE",
        style: customStyle,
        styleMode: "CUSTOM",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(201);
    const body = await res.json();

    try {
      const row = await prisma.project.findUniqueOrThrow({ where: { id: body.project.id } });
      expect(row.styleMode).toBe("CUSTOM");
      expect(row.style).toBe(customStyle);
    } finally {
      await prisma.project.deleteMany({ where: { id: body.project.id } });
    }
  });

  it("rejects creationMode ADAPTATION with a blank/missing sourceText as a 400 VALIDATION_ERROR (final review fix 1)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Adaptation missing sourceText project",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        creationMode: "ADAPTATION",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("rejects creationMode ADAPTATION with a whitespace-only sourceText as a 400 VALIDATION_ERROR (final review fix 1)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Adaptation blank sourceText project",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        creationMode: "ADAPTATION",
        sourceText: "   ",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("rejects creationMode AI_GENERATED (default) with a non-blank sourceText as a 400 VALIDATION_ERROR (final review fix 1)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "AI_GENERATED with stray sourceText project",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        sourceText: "Once upon a time...",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("creates a project with creationMode ADAPTATION and a real sourceText (regression guard, final review fix 1)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Adaptation with real sourceText project",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        creationMode: "ADAPTATION",
        sourceText: "Once upon a time, in a village by the river...",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(201);
    const body = await res.json();

    try {
      const row = await prisma.project.findUniqueOrThrow({ where: { id: body.project.id } });
      expect(row.creationMode).toBe("ADAPTATION");
      expect(row.sourceText).toBe("Once upon a time, in a village by the river...");
    } finally {
      await prisma.project.deleteMany({ where: { id: body.project.id } });
    }
  });

  it("rejects POST /api/projects with an out-of-catalog language as a 400 VALIDATION_ERROR (Task 2)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest("http://localhost/api/projects", {
      method: "POST",
      body: JSON.stringify({
        title: "Bad language project",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        language: "fr-FR",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await createProject(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("presigns a references PUT URL scoped under projects/{id}/refs/ and persists a ReferenceImage row", async () => {
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "ref.png", mime: "image/png", width: 800, height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key).toMatch(new RegExp(`^projects/${projectId}/refs/`));
    expect(typeof body.url).toBe("string");
    expect(body.url).toMatch(/^https?:\/\//);
    expect(typeof body.referenceImageId).toBe("string");

    const row = await prisma.referenceImage.findUnique({ where: { id: body.referenceImageId } });
    expect(row).not.toBeNull();
    expect(row?.projectId).toBe(projectId);
    expect(row?.storageKey).toBe(body.key);
    expect(row?.tag).toBe("OTHER");
    expect(row?.width).toBe(800);
    expect(row?.height).toBe(600);
  });

  it("rejects a path-traversal-style filename with 400 instead of building an unsafe S3 key", async () => {
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "../../etc/passwd", mime: "image/png" }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("rejects a filename containing a forward slash with 400", async () => {
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "sub/dir/evil.png", mime: "image/png" }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 (not 403) when a second user requests another user's project's references", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
        method: "POST",
        body: JSON.stringify({ filename: "ref.png", mime: "image/png" }),
        headers: { "content-type": "application/json" },
      });

      const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it(
    "enqueues story:generate, the real worker processes it, and SSE observes the progress message",
    async () => {
      const subscriberReq = new NextRequest(`http://localhost/api/projects/${projectId}/events`, {
        method: "GET",
      });
      const sseRes = await subscribeEvents(subscriberReq, { params: Promise.resolve({ id: projectId }) });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      // Give the SSE route's async subscribe() time to attach before publishing.
      await new Promise((resolve) => setTimeout(resolve, 200));

      const genReq = new NextRequest(`http://localhost/api/projects/${projectId}/story/generate`, {
        method: "POST",
      });
      const genRes = await generateStory(genReq, { params: Promise.resolve({ id: projectId }) });
      expect(genRes.status).toBe(202);
      const { job } = await genRes.json();
      expect(job.type).toBe("STORY_PLAN");
      expect(job.status).toBe("QUEUED");

      const bullJob = await queue.getJob(job.id);
      if (bullJob) {
        await bullJob.waitUntilFinished(queueEvents, 10_000);
      } else {
        // job may already be picked up/removed by the time we look it up
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      // No production code updates `Job.status` in Postgres once a BullMQ
      // job finishes (apps/worker's processors only publish SSE progress and
      // update the Project/Scene/Character rows they own) -- this test file
      // hand-rolls its own Worker callbacks above, so it also takes on
      // marking the Job row SUCCEEDED here itself, the same way a real
      // completion path would, so Task 2's `checkConcurrentPipelines` (which
      // counts QUEUED/RUNNING Job rows) doesn't see this job as still
      // in-flight for the rest of this describe block's later tests.
      await prisma.job.update({ where: { id: job.id }, data: { status: "SUCCEEDED" } });

      let received = "";
      const deadline = Date.now() + 5_000;
      while (!received.includes(`"status":"SUCCEEDED"`) && Date.now() < deadline) {
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise<{ value: undefined; done: false }>((resolve) =>
            setTimeout(() => resolve({ value: undefined, done: false }), 300),
          ),
        ]);
        if (done) break;
        if (value) received += decoder.decode(value, { stream: true });
      }
      await reader.cancel();

      expect(received).toContain(JSON.stringify({ projectId, type: "STORY_PLAN", status: "SUCCEEDED" }));

      const events = await prisma.jobEvent.findMany({
        where: { jobId: job.id },
        orderBy: { at: "asc" },
      });
      expect(events.map((e) => e.message)).toEqual(["RUNNING", "SUCCEEDED"]);

      // projectEventsChannel sanity check: the channel name this route
      // subscribed to is exactly the one apps/worker publishes to.
      expect(projectEventsChannel(projectId)).toBe(`project:${projectId}:events`);
    },
    15_000,
  );

  it("enqueues scenes:generate once and returns the same Job on a repeat call (idempotency key)", async () => {
    const req1 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/generate`, {
      method: "POST",
    });
    const res1 = await generateScenes(req1, { params: Promise.resolve({ id: projectId }) });
    expect(res1.status).toBe(202);
    const { job: job1 } = await res1.json();
    expect(job1.type).toBe("SCENE_SCRIPT");
    expect(job1.status).toBe("QUEUED");

    const req2 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/generate`, {
      method: "POST",
    });
    const res2 = await generateScenes(req2, { params: Promise.resolve({ id: projectId }) });
    expect(res2.status).toBe(200);
    const { job: job2 } = await res2.json();
    expect(job2.id).toBe(job1.id);

    await prisma.job.deleteMany({ where: { id: job1.id } });
  });

  it("returns 404 (not 403) when a second user requests another user's project's scenes:generate", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/generate`, {
        method: "POST",
      });

      const res = await generateScenes(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns the full project state (project + characters + scenes + references) for the owner", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}`, { method: "GET" });

    const res = await getProject(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.project.id).toBe(projectId);
    expect(Array.isArray(body.project.characters)).toBe(true);
    expect(Array.isArray(body.project.scenes)).toBe(true);
    expect(Array.isArray(body.project.references)).toBe(true);
  });

  it("returns 404 (not 403) when a second user requests GET /api/projects/:id for another user's project", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}`, { method: "GET" });

      const res = await getProject(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("PATCH /api/projects/:id updates setup fields and increments version on a matching version", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const before = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    const req = new NextRequest(`http://localhost/api/projects/${projectId}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Updated title", version: before.version }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchProject(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.project.title).toBe("Updated title");
    expect(body.project.version).toBe(before.version + 1);
  });

  it("PATCH /api/projects/:id returns 409 VERSION_CONFLICT on a stale version", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const current = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const staleVersion = current.version - 1;

    const req = new NextRequest(`http://localhost/api/projects/${projectId}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Stale update", version: staleVersion }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchProject(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("VERSION_CONFLICT");
  });

  it("PATCH /api/projects/:id rejects an out-of-range speechRate as a 400 VALIDATION_ERROR (Task 2)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const before = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    const req = new NextRequest(`http://localhost/api/projects/${projectId}`, {
      method: "PATCH",
      body: JSON.stringify({ speechRate: 25, version: before.version }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchProject(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("GET /api/projects/:id/estimate returns a positive cost/time estimate before any Scene rows exist", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const existingScenes = await prisma.scene.count({ where: { projectId } });
    expect(existingScenes).toBe(0);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/estimate`, { method: "GET" });
    const res = await getEstimate(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.costUsd).toBeGreaterThan(0);
    expect(body.timeSeconds).toBeGreaterThan(0);
  });

  it("GET /api/projects/:id/estimate returns a positive cost/time estimate once Scene rows exist", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    await prisma.scene.create({
      data: {
        id: randomUUID(),
        projectId,
        index: 0,
        durationSec: 5,
        characterSlugs: [],
        setting: "a village",
        voiceover: "Once upon a time.",
        imagePrompt: "a village at dawn",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    try {
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/estimate`, { method: "GET" });
      const res = await getEstimate(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.costUsd).toBeGreaterThan(0);
      expect(body.timeSeconds).toBeGreaterThan(0);
    } finally {
      await prisma.scene.deleteMany({ where: { projectId } });
    }
  });

  it("POST /projects/:id/story/approve sets status=CHARACTERS_READY and enqueues a SCENE_SCRIPT job", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    await prisma.project.update({ where: { id: projectId }, data: { status: "STORY_READY" } });

    try {
      const req = new NextRequest(`http://localhost/projects/${projectId}/story/approve`, { method: "POST" });
      const res = await approveStory(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.job.type).toBe("SCENE_SCRIPT");

      const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
      expect(project.status).toBe("CHARACTERS_READY");
    } finally {
      await prisma.job.deleteMany({ where: { projectId, type: "SCENE_SCRIPT" } });
    }
  });

  it("returns 404 (not 403) when a second user requests another user's project's story/approve", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/projects/${projectId}/story/approve`, { method: "POST" });
      const res = await approveStory(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("POST /projects/:id/scenes/approve sets status=SCENES_READY", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    await prisma.project.update({ where: { id: projectId }, data: { status: "CHARACTERS_READY" } });

    const req = new NextRequest(`http://localhost/projects/${projectId}/scenes/approve`, { method: "POST" });
    const res = await approveScenes(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.project.status).toBe("SCENES_READY");
  });

  it("returns 404 (not 403) when a second user requests another user's project's scenes/approve", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/projects/${projectId}/scenes/approve`, { method: "POST" });
      const res = await approveScenes(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it(
    "enqueues characters:generate, the real worker processes each character, and each ends with a fetchable CHARACTER_IMAGE Asset",
    async () => {
      mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

      // processStoryPlan (the earlier story:generate test) already
      // persisted real Character rows for this project.
      const characters = await prisma.character.findMany({ where: { projectId } });
      expect(characters.length).toBeGreaterThan(0);

      const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/generate`, {
        method: "POST",
      });
      const res = await generateCharacters(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.jobs).toHaveLength(characters.length);
      for (const job of body.jobs) {
        expect(job.type).toBe("CHARACTER_IMAGE");
        expect(job.status).toBe("QUEUED");
      }

      await Promise.all(
        (body.jobs as { id: string }[]).map(async (job) => {
          const bullJob = await characterImageQueue.getJob(job.id);
          if (bullJob) {
            await bullJob.waitUntilFinished(characterImageQueueEvents, 10_000);
          } else {
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
          // See the story:generate test's own comment above -- marking the
          // Job row SUCCEEDED here keeps Task 2's `checkConcurrentPipelines`
          // from treating a finished job as still in-flight.
          await prisma.job.update({ where: { id: job.id }, data: { status: "SUCCEEDED" } });
        }),
      );

      for (const character of characters) {
        const asset = await prisma.asset.findFirstOrThrow({
          where: { characterId: character.id, kind: "CHARACTER_IMAGE" },
        });
        expect(asset.projectId).toBe(projectId);
        expect(asset.inputHash.length).toBeGreaterThan(0);

        const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
        expect(object.ContentLength).toBeGreaterThan(0);
      }
    },
    15_000,
  );

  it("POST /characters/generate returns the same Jobs on a repeat call (per-character idempotency key)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const characters = await prisma.character.findMany({ where: { projectId } });

    const req1 = new NextRequest(`http://localhost/api/projects/${projectId}/characters/generate`, {
      method: "POST",
    });
    const res1 = await generateCharacters(req1, { params: Promise.resolve({ id: projectId }) });
    const body1 = await res1.json();

    const req2 = new NextRequest(`http://localhost/api/projects/${projectId}/characters/generate`, {
      method: "POST",
    });
    const res2 = await generateCharacters(req2, { params: Promise.resolve({ id: projectId }) });
    const body2 = await res2.json();

    expect((body1.jobs as { id: string }[]).map((j) => j.id).sort()).toEqual(
      (body2.jobs as { id: string }[]).map((j) => j.id).sort(),
    );
    expect(body1.jobs).toHaveLength(characters.length);
  });

  it("returns 404 (not 403) when a second user requests another user's project's characters/generate", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/generate`, {
        method: "POST",
      });
      const res = await generateCharacters(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("rejects POST /scenes/run with an unsupported stage value as a 400, not a silent no-op", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
      method: "POST",
      body: JSON.stringify({ stages: ["render"] }),
      headers: { "content-type": "application/json" },
    });

    const res = await runScenes(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it(
    "enqueues scenes:run{stages:['image']}, the real worker processes a scene with a locked character, " +
      "and it ends with a processed Asset and Scene.imageStatus=SUCCEEDED",
    async () => {
      mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

      const sceneCharacterId = randomUUID();
      const lockedAssetId = randomUUID();
      const sceneId = randomUUID();
      const lockedAssetKey = `projects/${projectId}/characters/${sceneCharacterId}/${lockedAssetId}.png`;

      await putObject(lockedAssetKey, FIXTURE_PNG, "image/png", { client: s3 });
      await prisma.asset.create({
        data: {
          id: lockedAssetId,
          projectId,
          characterId: sceneCharacterId,
          kind: "CHARACTER_IMAGE",
          source: "GENERATED",
          storageKey: lockedAssetKey,
          mime: "image/png",
          inputHash: "fixture-hash-route-test",
          params: {},
          version: 1,
        },
      });
      await prisma.character.create({
        data: {
          id: sceneCharacterId,
          projectId,
          slug: "run-c1",
          name: "Run Test Character",
          nameEn: "Run Test Character",
          role: "protagonist",
          description: "A character for the scenes:run route test.",
          imagePrompt: "Full body character reference sheet.",
          visualAnchor: "A test character.",
          referenceImageIds: [],
          lockedAssetId,
          order: 0,
        },
      });
      await prisma.scene.create({
        data: {
          id: sceneId,
          projectId,
          index: 0,
          durationSec: 5,
          characterSlugs: ["run-c1"],
          setting: "a test setting",
          voiceover: "A test line.",
          imagePrompt: "The character stands in a test setting.",
          motionPrompt: "slow pan",
          imageStatus: "PENDING",
          clipStatus: "PENDING",
          audioStatus: "PENDING",
        },
      });

      try {
        const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
          method: "POST",
          body: JSON.stringify({ stages: ["image"], ids: [sceneId] }),
          headers: { "content-type": "application/json" },
        });

        const res = await runScenes(req, { params: Promise.resolve({ id: projectId }) });
        expect(res.status).toBe(202);
        const body = await res.json();
        expect(body.jobs).toHaveLength(1);
        expect(body.jobs[0].type).toBe("SCENE_IMAGE");
        expect(body.jobs[0].status).toBe("QUEUED");

        const queuedScene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
        expect(queuedScene.imageStatus).toBe("QUEUED");

        const bullJob = await sceneImageQueue.getJob(body.jobs[0].id);
        if (bullJob) {
          await bullJob.waitUntilFinished(sceneImageQueueEvents, 10_000);
        } else {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        // See the story:generate test's own comment above -- marking the Job
        // row SUCCEEDED here keeps Task 2's `checkConcurrentPipelines` from
        // treating a finished job as still in-flight.
        await prisma.job.update({ where: { id: body.jobs[0].id }, data: { status: "SUCCEEDED" } });

        const asset = await prisma.asset.findFirstOrThrow({ where: { sceneId, kind: "SCENE_IMAGE" } });
        expect(asset.projectId).toBe(projectId);
        const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
        expect(object.ContentLength).toBeGreaterThan(0);

        const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
        expect(scene.imageStatus).toBe("SUCCEEDED");
        expect(scene.selectedImageId).toBe(asset.id);

        // Repeat call returns the same Job (per-scene idempotency key).
        const req2 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
          method: "POST",
          body: JSON.stringify({ stages: ["image"], ids: [sceneId] }),
          headers: { "content-type": "application/json" },
        });
        const res2 = await runScenes(req2, { params: Promise.resolve({ id: projectId }) });
        expect(res2.status).toBe(202);
        const body2 = await res2.json();
        expect(body2.jobs[0].id).toBe(body.jobs[0].id);
      } finally {
        await prisma.asset.deleteMany({ where: { sceneId } });
        await prisma.jobEvent.deleteMany({ where: { job: { sceneId } } });
        await prisma.job.deleteMany({ where: { sceneId } });
        await prisma.scene.deleteMany({ where: { id: sceneId } });
        await prisma.character.deleteMany({ where: { id: sceneCharacterId } });
      }
    },
    15_000,
  );

  it(
    "enqueues scenes:run{stages:['audio']}, the real worker processes a scene, and it ends with " +
      "Asset(AUDIO)+Asset(SUBTITLE) and Scene.audioStatus=SUCCEEDED",
    async () => {
      mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

      const sceneId = randomUUID();
      await prisma.scene.create({
        data: {
          id: sceneId,
          projectId,
          index: 1,
          durationSec: 10,
          characterSlugs: [],
          setting: "a test setting",
          voiceover: "A short test line.",
          imagePrompt: "The character stands in a test setting.",
          motionPrompt: "slow pan",
          imageStatus: "PENDING",
          clipStatus: "PENDING",
          audioStatus: "PENDING",
        },
      });

      try {
        const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
          method: "POST",
          body: JSON.stringify({ stages: ["audio"], ids: [sceneId] }),
          headers: { "content-type": "application/json" },
        });

        const res = await runScenes(req, { params: Promise.resolve({ id: projectId }) });
        expect(res.status).toBe(202);
        const body = await res.json();
        expect(body.jobs).toHaveLength(1);
        expect(body.jobs[0].type).toBe("TTS");
        expect(body.jobs[0].status).toBe("QUEUED");

        const queuedScene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
        expect(queuedScene.audioStatus).toBe("QUEUED");

        const bullJob = await ttsQueue.getJob(body.jobs[0].id);
        if (bullJob) {
          await bullJob.waitUntilFinished(ttsQueueEvents, 10_000);
        } else {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        // See the story:generate test's own comment above -- marking the Job
        // row SUCCEEDED here keeps Task 2's `checkConcurrentPipelines` from
        // treating a finished job as still in-flight.
        await prisma.job.update({ where: { id: body.jobs[0].id }, data: { status: "SUCCEEDED" } });

        const audioAsset = await prisma.asset.findFirstOrThrow({ where: { sceneId, kind: "AUDIO" } });
        expect(audioAsset.projectId).toBe(projectId);
        const subtitleAsset = await prisma.asset.findFirstOrThrow({ where: { sceneId, kind: "SUBTITLE" } });
        expect(subtitleAsset.mime).toBe("application/x-subrip");

        const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
        expect(scene.audioStatus).toBe("SUCCEEDED");
        expect(scene.selectedAudioId).toBe(audioAsset.id);

        // Repeat call returns the same Job (per-scene idempotency key).
        const req2 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
          method: "POST",
          body: JSON.stringify({ stages: ["audio"], ids: [sceneId] }),
          headers: { "content-type": "application/json" },
        });
        const res2 = await runScenes(req2, { params: Promise.resolve({ id: projectId }) });
        expect(res2.status).toBe(202);
        const body2 = await res2.json();
        expect(body2.jobs[0].id).toBe(body.jobs[0].id);

        // `force: true` bypasses that idempotency key and always re-enqueues.
        const req3 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
          method: "POST",
          body: JSON.stringify({ stages: ["audio"], ids: [sceneId], force: true }),
          headers: { "content-type": "application/json" },
        });
        const res3 = await runScenes(req3, { params: Promise.resolve({ id: projectId }) });
        expect(res3.status).toBe(202);
        const body3 = await res3.json();
        expect(body3.jobs[0].id).not.toBe(body.jobs[0].id);

        const forcedBullJob = await ttsQueue.getJob(body3.jobs[0].id);
        if (forcedBullJob) {
          await forcedBullJob.waitUntilFinished(ttsQueueEvents, 10_000);
        } else {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        // See the story:generate test's own comment above -- marking the Job
        // row SUCCEEDED here keeps Task 2's `checkConcurrentPipelines` from
        // treating a finished job as still in-flight.
        await prisma.job.update({ where: { id: body3.jobs[0].id }, data: { status: "SUCCEEDED" } });
        const audioAssetCount = await prisma.asset.count({ where: { sceneId, kind: "AUDIO" } });
        expect(audioAssetCount).toBe(2);
      } finally {
        await prisma.asset.deleteMany({ where: { sceneId } });
        await prisma.jobEvent.deleteMany({ where: { job: { sceneId } } });
        await prisma.job.deleteMany({ where: { sceneId } });
        await prisma.scene.deleteMany({ where: { id: sceneId } });
      }
    },
    20_000,
  );

  it(
    "enqueues scenes:run{stages:['clip']}, the real worker processes a scene with a processed scene image, " +
      "and it ends with a CLIP Asset and Scene.clipStatus=SUCCEEDED",
    async () => {
      mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

      const sceneId = randomUUID();
      const imageAssetId = randomUUID();
      const imageKey = `projects/${projectId}/scenes/${sceneId}/processed.png`;
      await putObject(imageKey, FIXTURE_PNG, "image/png", { client: s3 });
      await prisma.asset.create({
        data: {
          id: imageAssetId,
          projectId,
          sceneId,
          kind: "SCENE_IMAGE_PROCESSED",
          source: "GENERATED",
          storageKey: imageKey,
          mime: "image/png",
          width: 64,
          height: 64,
          inputHash: "fixture-image-hash-route-test",
          params: {},
          version: 1,
        },
      });
      await prisma.scene.create({
        data: {
          id: sceneId,
          projectId,
          index: 2,
          durationSec: 5,
          characterSlugs: [],
          setting: "a test setting",
          voiceover: "A test line.",
          imagePrompt: "The character stands in a test setting.",
          motionPrompt: "The character waves gently.",
          camera: "slow_push_in",
          imageStatus: "SUCCEEDED",
          clipStatus: "PENDING",
          audioStatus: "PENDING",
          selectedImageId: imageAssetId,
        },
      });
      // Phase 3: scenes/run's "clip" stage fans out per SceneSubClip, not
      // once per scene -- this scene needs its own sub-clip row (the
      // backfill script's shape for a pre-Phase-3 scene) or zero clip jobs
      // get queued.
      const subClipId = randomUUID();
      await prisma.sceneSubClip.create({
        data: {
          id: subClipId,
          sceneId,
          order: 1,
          durationSec: 5,
          motionPrompt: "The character waves gently.",
          camera: "slow_push_in",
          imageSource: "SCENE_IMAGE",
          clipStatus: "PENDING",
        },
      });

      try {
        const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
          method: "POST",
          body: JSON.stringify({ stages: ["clip"], ids: [sceneId] }),
          headers: { "content-type": "application/json" },
        });

        const res = await runScenes(req, { params: Promise.resolve({ id: projectId }) });
        expect(res.status).toBe(202);
        const body = await res.json();
        expect(body.jobs).toHaveLength(1);
        expect(body.jobs[0].type).toBe("VIDEO_CLIP");
        expect(body.jobs[0].status).toBe("QUEUED");

        const queuedSubClip = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } });
        expect(queuedSubClip.clipStatus).toBe("QUEUED");

        const bullJob = await videoQueue.getJob(body.jobs[0].id);
        if (bullJob) {
          await bullJob.waitUntilFinished(videoQueueEvents, 10_000);
        } else {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        // See the story:generate test's own comment above -- marking the Job
        // row SUCCEEDED here keeps Task 2's `checkConcurrentPipelines` from
        // treating a finished job as still in-flight.
        await prisma.job.update({ where: { id: body.jobs[0].id }, data: { status: "SUCCEEDED" } });

        const asset = await prisma.asset.findFirstOrThrow({ where: { sceneId, kind: "CLIP" } });
        expect(asset.projectId).toBe(projectId);
        expect(asset.subClipId).toBe(subClipId);
        const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
        expect(object.ContentLength).toBeGreaterThan(0);

        const subClip = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } });
        expect(subClip.clipStatus).toBe("SUCCEEDED");
        expect(subClip.selectedClipId).toBe(asset.id);

        // Repeat call returns the same Job (per-scene idempotency key).
        const req2 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
          method: "POST",
          body: JSON.stringify({ stages: ["clip"], ids: [sceneId] }),
          headers: { "content-type": "application/json" },
        });
        const res2 = await runScenes(req2, { params: Promise.resolve({ id: projectId }) });
        expect(res2.status).toBe(202);
        const body2 = await res2.json();
        expect(body2.jobs[0].id).toBe(body.jobs[0].id);
      } finally {
        await prisma.asset.deleteMany({ where: { sceneId } });
        await prisma.jobEvent.deleteMany({ where: { job: { sceneId } } });
        await prisma.job.deleteMany({ where: { sceneId } });
        await prisma.sceneSubClip.deleteMany({ where: { sceneId } });
        await prisma.scene.deleteMany({ where: { id: sceneId } });
      }
    },
    15_000,
  );

  it("returns 404 (not 403) when a second user requests another user's project's scenes/run", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
        method: "POST",
        body: JSON.stringify({ stages: ["image"] }),
        headers: { "content-type": "application/json" },
      });
      const res = await runScenes(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
