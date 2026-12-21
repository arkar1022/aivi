import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as selectSceneAudio } from "./route";

vi.mock("../../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test`), same shape as
 * `image/select/route.test.ts`.
 *
 * Covers the brief's Test/evidence line for `select`: 200 + persisted
 * `selectedAudioId`, 404 cross-user, 404 for an `assetId` belonging to a
 * different scene.
 */
describe("POST /api/projects/:id/scenes/:sid/audio/select", () => {
  let userId: string;
  let projectId: string;
  let sceneId: string;
  let otherSceneId: string;
  let assetId: string;
  let otherSceneAssetId: string;
  let nonAudioAssetId: string;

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
        title: "Task 5 audio select test project",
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
        voiceover: "v",
        imagePrompt: "p",
        motionPrompt: "m",
        imageStatus: "SUCCEEDED",
        clipStatus: "PENDING",
        audioStatus: "SUCCEEDED",
      },
    });

    otherSceneId = randomUUID();
    await prisma.scene.create({
      data: {
        id: otherSceneId,
        projectId,
        index: 1,
        act: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "A meadow",
        voiceover: "v2",
        imagePrompt: "p2",
        motionPrompt: "m2",
        imageStatus: "SUCCEEDED",
        clipStatus: "PENDING",
        audioStatus: "SUCCEEDED",
      },
    });

    assetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: assetId,
        projectId,
        sceneId,
        kind: "AUDIO",
        source: "GENERATED",
        storageKey: `projects/${projectId}/scenes/${sceneId}/take.mp3`,
        mime: "audio/mpeg",
        inputHash: "hash1",
        params: {},
        version: 1,
      },
    });

    otherSceneAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: otherSceneAssetId,
        projectId,
        sceneId: otherSceneId,
        kind: "AUDIO",
        source: "GENERATED",
        storageKey: `projects/${projectId}/scenes/${otherSceneId}/take.mp3`,
        mime: "audio/mpeg",
        inputHash: "hash2",
        params: {},
        version: 1,
      },
    });

    nonAudioAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: nonAudioAssetId,
        projectId,
        sceneId,
        kind: "SCENE_IMAGE",
        source: "GENERATED",
        storageKey: `projects/${projectId}/scenes/${sceneId}/take.png`,
        mime: "image/png",
        inputHash: "hash3",
        params: {},
        version: 1,
      },
    });
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/select`, {
      method: "POST",
      body: JSON.stringify({ assetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await selectSceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(401);
  });

  it("selects the asset and persists selectedAudioId (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/select`, {
      method: "POST",
      body: JSON.stringify({ assetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await selectSceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scene.selectedAudioId).toBe(assetId);
    expect(body.scene.audioStatus).toBe("SUCCEEDED");

    const row = await prisma.scene.findUnique({ where: { id: sceneId } });
    expect(row?.selectedAudioId).toBe(assetId);
    expect(row?.audioStatus).toBe("SUCCEEDED");
  });

  it("returns 404 when assetId belongs to a different scene", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/select`, {
      method: "POST",
      body: JSON.stringify({ assetId: otherSceneAssetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await selectSceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("NOT_FOUND");
  });

  it("returns 404 when assetId belongs to the scene but is not kind=AUDIO", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/select`, {
      method: "POST",
      body: JSON.stringify({ assetId: nonAudioAssetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await selectSceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("NOT_FOUND");
  });

  it("returns 404 (not 403) when a second user requests another user's scene", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/select`, {
        method: "POST",
        body: JSON.stringify({ assetId }),
        headers: { "content-type": "application/json" },
      });

      const res = await selectSceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
