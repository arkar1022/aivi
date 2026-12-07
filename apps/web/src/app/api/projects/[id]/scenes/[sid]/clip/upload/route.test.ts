import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as uploadSceneClip } from "./route";

vi.mock("../../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + MinIO (brief's
 * Command: `pnpm --filter @storyreel/web test`), same shape as
 * `audio/upload/route.test.ts`.
 *
 * Covers the brief's Test/evidence line for `upload`: 200 + persisted
 * effect, 404 cross-user, 404 for a foreign-project `sid`.
 */
describe("POST /api/projects/:id/scenes/:sid/clip/upload", () => {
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
        title: "Task 4 clip upload test project",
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
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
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
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/clip/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "take.mp4", mime: "video/mp4" }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadSceneClip(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(401);
  });

  it("creates a queryable CLIP/MANUAL_UPLOAD Asset row and returns a presigned URL (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/clip/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "take.mp4", mime: "video/mp4" }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadSceneClip(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key).toMatch(new RegExp(`^projects/${projectId}/scenes/${sceneId}/clip-uploads/`));
    expect(typeof body.url).toBe("string");
    expect(typeof body.assetId).toBe("string");

    const row = await prisma.asset.findUnique({ where: { id: body.assetId } });
    expect(row).not.toBeNull();
    expect(row?.sceneId).toBe(sceneId);
    expect(row?.kind).toBe("CLIP");
    expect(row?.source).toBe("MANUAL_UPLOAD");
    expect(row?.storageKey).toBe(body.key);
    expect(row?.mime).toBe("video/mp4");
    expect(row?.version).toBe(1);
  });

  it("rejects a path-traversal filename with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/clip/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "../../evil.mp4", mime: "video/mp4" }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadSceneClip(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 (not 403) when a second user requests another user's scene", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/clip/upload`, {
        method: "POST",
        body: JSON.stringify({ filename: "take2.mp4", mime: "video/mp4" }),
        headers: { "content-type": "application/json" },
      });

      const res = await uploadSceneClip(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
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
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${otherSceneId}/clip/upload`, {
        method: "POST",
        body: JSON.stringify({ filename: "take3.mp4", mime: "video/mp4" }),
        headers: { "content-type": "application/json" },
      });

      const res = await uploadSceneClip(req, { params: Promise.resolve({ id: projectId, sid: otherSceneId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.scene.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });
});
