import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as runRoute } from "./route";
import { getSceneImageQueue, getTtsQueue, getVideoQueue } from "../../../../../../lib/queueClient";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres/Redis (brief's
 * Command: `pnpm --filter @storyreel/web test`). Covers Task 1 (M8
 * Hardening)'s budget gate: 402 BUDGET_EXCEEDED + no new Job when the
 * project is at/over its budgetCapUsd, and a non-regression case proving a
 * project under cap (or with no cap) still creates a Job exactly as before.
 */
describe("POST /api/projects/:id/scenes/run", () => {
  let userId: string;
  const projectIds: string[] = [];

  function makeRequest(projectId: string, body: unknown): NextRequest {
    return new NextRequest(`http://localhost/api/projects/${projectId}/scenes/run`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  beforeAll(async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, role: "USER" } });
  });

  afterAll(async () => {
    // Deleted before Job: a live local worker process (this repo's own dev
    // convention, `pnpm dev`, not containerized) may have already picked up
    // one of these real BullMQ-enqueued jobs and appended a JobEvent row,
    // which would otherwise foreign-key-violate a plain Job delete.
    await prisma.jobEvent.deleteMany({ where: { job: { projectId: { in: projectIds } } } });
    await prisma.job.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.usageLedger.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.asset.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.sceneSubClip.deleteMany({ where: { scene: { projectId: { in: projectIds } } } });
    await prisma.scene.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    await getSceneImageQueue().close();
    await getTtsQueue().close();
    await getVideoQueue().close();
  });

  async function createProjectWithScene(budgetCapUsd: number | null): Promise<string> {
    const projectId = randomUUID();
    projectIds.push(projectId);
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 1 budget test project",
        status: "SCENES_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        budgetCapUsd: budgetCapUsd ?? undefined,
      },
    });
    await prisma.scene.create({
      data: {
        id: randomUUID(),
        projectId,
        index: 0,
        durationSec: 5,
        characterSlugs: [],
        setting: "a forest",
        voiceover: "Once upon a time.",
        imagePrompt: "a forest scene",
        motionPrompt: "gentle breeze",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });
    return projectId;
  }

  it("returns 402 BUDGET_EXCEEDED and creates no Job when the project is at/over its budget cap", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProjectWithScene(1);
    await prisma.usageLedger.create({
      data: { id: randomUUID(), projectId, provider: "gemini", unitType: "image", units: 1, costUsd: 1 },
    });

    const res = await runRoute(makeRequest(projectId, { stages: ["image"] }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error).toBe("BUDGET_EXCEEDED");
    expect(body.spentUsd).toBe(1);
    expect(body.capUsd).toBe(1);

    const jobs = await prisma.job.findMany({ where: { projectId } });
    expect(jobs).toHaveLength(0);
  });

  it("creates a SCENE_IMAGE Job when the project is under its budget cap (non-regression)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProjectWithScene(10);

    const res = await runRoute(makeRequest(projectId, { stages: ["image"] }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0].type).toBe("SCENE_IMAGE");
  });

  it("creates a Job when the project has no budgetCapUsd set (non-regression)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProjectWithScene(null);

    const res = await runRoute(makeRequest(projectId, { stages: ["image"] }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.jobs).toHaveLength(1);
  });

  it("returns 429 RATE_LIMITED and creates no Job when the concurrent-pipeline limit is reached (Task 2)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProjectWithScene(null);

    // Seed enough in-flight (QUEUED/RUNNING) jobs for this user, across
    // whatever projects earlier tests in this file already created, to hit
    // the default concurrent-pipelines limit (3) regardless of test order.
    const existing = await prisma.job.count({
      where: { status: { in: ["QUEUED", "RUNNING"] }, project: { userId } },
    });
    for (let i = existing; i < 3; i++) {
      await prisma.job.create({
        data: {
          id: randomUUID(),
          projectId,
          type: "STORY_PLAN",
          status: "QUEUED",
          maxAttempts: 3,
          idempotencyKey: randomUUID(),
        },
      });
    }
    const jobCountBefore = await prisma.job.count({ where: { projectId } });

    const res = await runRoute(makeRequest(projectId, { stages: ["image"] }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toBe("RATE_LIMITED");
    expect(body.reason).toBe("concurrent_pipelines");

    const jobCountAfter = await prisma.job.count({ where: { projectId } });
    expect(jobCountAfter).toBe(jobCountBefore);
    const sceneImageJobs = await prisma.job.findMany({ where: { projectId, type: "SCENE_IMAGE" } });
    expect(sceneImageJobs).toHaveLength(0);
  });

  it("queues exactly the server-selected fallback subclips", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    await prisma.job.updateMany({ where: { projectId: { in: projectIds }, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "SUCCEEDED" } });
    const projectId = await createProjectWithScene(null);
    const scene = await prisma.scene.findFirstOrThrow({ where: { projectId } });
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await prisma.sceneSubClip.createMany({ data: ids.map((id, order) => ({
      id, sceneId: scene.id, order, durationSec: order === 0 ? 3 : 1,
      motionPrompt: "pan", camera: "wide", imageSource: "SCENE_IMAGE", clipStatus: "SUCCEEDED",
    })) });
    for (const [order, id] of ids.entries()) {
      const assetId = randomUUID();
      await prisma.asset.create({ data: {
        id: assetId, projectId, sceneId: scene.id, subClipId: id, kind: "CLIP",
        source: order === 1 ? "FALLBACK" : "GENERATED", storageKey: `clip-${assetId}.mp4`, mime: "video/mp4",
        inputHash: randomUUID(), params: {}, version: 1,
      } });
      await prisma.sceneSubClip.update({ where: { id }, data: { selectedClipId: assetId } });
    }
    const res = await runRoute(makeRequest(projectId, { stages: ["clip"], force: true, fallbackOnly: true, subClipIds: ids }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(202);
    expect((await res.json()).queuedCount).toBe(1);
    const jobs = await prisma.job.findMany({ where: { projectId, type: "VIDEO_CLIP" } });
    expect(jobs.map((job) => job.subClipId)).toEqual([ids[1]]);
    expect((await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: ids[0] } })).clipStatus).toBe("SUCCEEDED");
    expect((await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: ids[2] } })).clipStatus).toBe("SUCCEEDED");
  });

  it("fallbackOnly with zero fallback subclips queues nothing and keeps the saved EDL", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    await prisma.job.updateMany({ where: { projectId: { in: projectIds }, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "SUCCEEDED" } });
    const projectId = await createProjectWithScene(null);
    const savedEdl = { version: 4, marker: "user-timeline" };
    await prisma.project.update({ where: { id: projectId }, data: { edl: savedEdl } });
    const scene = await prisma.scene.findFirstOrThrow({ where: { projectId } });
    const subClipId = randomUUID();
    await prisma.sceneSubClip.create({ data: {
      id: subClipId, sceneId: scene.id, order: 1, durationSec: 5,
      motionPrompt: "pan", camera: "pan_left", imageSource: "SCENE_IMAGE", clipStatus: "SUCCEEDED",
    } });
    const assetId = randomUUID();
    await prisma.asset.create({ data: {
      id: assetId, projectId, sceneId: scene.id, subClipId, kind: "CLIP",
      source: "GENERATED", storageKey: `clip-${assetId}.mp4`, mime: "video/mp4",
      inputHash: randomUUID(), params: {}, version: 1,
    } });
    await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { selectedClipId: assetId } });

    const res = await runRoute(makeRequest(projectId, { stages: ["clip"], force: true, fallbackOnly: true }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(202);
    expect((await res.json()).queuedCount).toBe(0);
    expect(await prisma.job.count({ where: { projectId, type: "VIDEO_CLIP" } })).toBe(0);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).edl).toEqual(savedEdl);
  });
});
