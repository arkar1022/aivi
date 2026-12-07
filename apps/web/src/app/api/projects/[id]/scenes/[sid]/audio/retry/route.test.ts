import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as retrySceneAudio } from "./route";

vi.mock("../../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + Redis (brief's
 * Command: `pnpm --filter @storyreel/web test`), same shape as
 * `image/retry/route.test.ts`.
 *
 * Covers the brief's Test/evidence line for `retry`: 200 + persisted
 * effect (a fresh, non-deduped Job), 404 cross-user, 404 for a
 * foreign-project `sid`.
 */
describe("POST /api/projects/:id/scenes/:sid/audio/retry", () => {
  let userId: string;
  let projectId: string;
  let sceneId: string;

  beforeAll(async () => {
    userId = randomUUID();
    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.test`, role: "USER" },
    });

    projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 5 audio retry test project",
        status: "CHARACTERS_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    sceneId = randomUUID();
    await prisma.scene.create({
      data: {
        id: sceneId,
        projectId,
        index: 0,
        act: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "A forest clearing",
        voiceover: "Original voiceover",
        imagePrompt: "Original image prompt",
        motionPrompt: "Original motion prompt",
        shotType: "wide",
        mood: "calm",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });
  });

  afterAll(async () => {
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });

    const res = await retrySceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(401);
  });

  it("enqueues a fresh, non-deduped Job and optionally updates voiceover (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req1 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({ editVoiceover: "A new edited voiceover" }),
      headers: { "content-type": "application/json" },
    });
    const res1 = await retrySceneAudio(req1, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res1.status).toBe(202);
    const body1 = await res1.json();
    expect(body1.job.sceneId).toBe(sceneId);
    expect(body1.job.type).toBe("TTS");

    const sceneAfterFirst = await prisma.scene.findUnique({ where: { id: sceneId } });
    expect(sceneAfterFirst?.voiceover).toBe("A new edited voiceover");
    expect(sceneAfterFirst?.audioStatus).toBe("QUEUED");

    // A second retry call (no editVoiceover) must enqueue a SECOND, distinct
    // Job -- never deduped against the first retry's idempotency key, unlike
    // `scenes/run/route.ts`'s first-generation path.
    const req2 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });
    const res2 = await retrySceneAudio(req2, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res2.status).toBe(202);
    const body2 = await res2.json();
    expect(body2.job.id).not.toBe(body1.job.id);

    const jobs = await prisma.job.findMany({ where: { sceneId, type: "TTS" } });
    expect(jobs.length).toBe(2);
    expect(new Set(jobs.map((j) => j.idempotencyKey)).size).toBe(2);
  });

  it("returns 404 (not 403) when a second user requests another user's scene", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      });

      const res = await retrySceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 404 for a sid that belongs to a different project", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const otherProjectId = randomUUID();
    await prisma.project.create({
      data: {
        id: otherProjectId,
        userId,
        title: "Other project",
        status: "CHARACTERS_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });
    const otherSceneId = randomUUID();
    await prisma.scene.create({
      data: {
        id: otherSceneId,
        projectId: otherProjectId,
        index: 0,
        act: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "Another setting",
        voiceover: "v",
        imagePrompt: "p",
        motionPrompt: "m",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    try {
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${otherSceneId}/audio/retry`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      });

      const res = await retrySceneAudio(req, { params: Promise.resolve({ id: projectId, sid: otherSceneId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.scene.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });
});
