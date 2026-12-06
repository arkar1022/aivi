import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { PATCH as patchScene } from "./route";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test`), same shape as task-06's
 * `characters/[cid]/route.test.ts` (200 + persisted change, 404
 * NOT_FOUND, never 403, for a non-owner or a cross-project id).
 */
describe("PATCH /api/projects/:id/scenes/:sid", () => {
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
        title: "Task 7 test project",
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
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated PATCH with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}`, {
      method: "PATCH",
      body: JSON.stringify({ voiceover: "x" }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchScene(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(401);
  });

  it("persists a voiceover edit for the owner (200, row updated)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}`, {
      method: "PATCH",
      body: JSON.stringify({ voiceover: "Updated voiceover" }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchScene(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scene.voiceover).toBe("Updated voiceover");

    const row = await prisma.scene.findUnique({ where: { id: sceneId } });
    expect(row?.voiceover).toBe("Updated voiceover");
    // Untouched fields survive the partial update.
    expect(row?.imagePrompt).toBe("Original image prompt");
  });

  it("returns 404 (not 403) when a second user requests another user's scene", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}`, {
        method: "PATCH",
        body: JSON.stringify({ voiceover: "Hijacked" }),
        headers: { "content-type": "application/json" },
      });

      const res = await patchScene(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 404 for an sid that belongs to a different project", async () => {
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
        shotType: "wide",
        mood: "calm",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    try {
      // Owner of `projectId`, but the sid belongs to `otherProjectId` --
      // same owner, wrong project: the route must still 404, not update.
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${otherSceneId}`, {
        method: "PATCH",
        body: JSON.stringify({ voiceover: "Hijacked" }),
        headers: { "content-type": "application/json" },
      });

      const res = await patchScene(req, { params: Promise.resolve({ id: projectId, sid: otherSceneId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.scene.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });

  it("rejects a wrong-typed field with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}`, {
      method: "PATCH",
      body: JSON.stringify({ voiceover: 123 }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchScene(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });
});
