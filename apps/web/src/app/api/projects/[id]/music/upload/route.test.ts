import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as uploadMusic } from "./route";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + MinIO (brief's
 * Command: `pnpm --filter @storyreel/web test`), same shape as the
 * scene-scoped `clip/upload`/`audio/upload` route tests.
 *
 * Covers the brief's Test/evidence line for `music/upload`: 200 +
 * persisted `Asset(kind="MUSIC", source="MANUAL_UPLOAD")`, 400
 * path-traversal filename rejection, 404 cross-user.
 */
describe("POST /api/projects/:id/music/upload", () => {
  let userId: string;
  let projectId: string;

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
        title: "Task 2 music upload test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/music/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "track.mp3", mime: "audio/mpeg" }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadMusic(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(401);
  });

  it("creates a queryable MUSIC/MANUAL_UPLOAD Asset row and returns a presigned URL (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/music/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "track.mp3", mime: "audio/mpeg" }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadMusic(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key).toMatch(new RegExp(`^projects/${projectId}/music-uploads/`));
    expect(typeof body.url).toBe("string");
    expect(typeof body.assetId).toBe("string");

    const row = await prisma.asset.findUnique({ where: { id: body.assetId } });
    expect(row).not.toBeNull();
    expect(row?.projectId).toBe(projectId);
    expect(row?.sceneId).toBeNull();
    expect(row?.kind).toBe("MUSIC");
    expect(row?.source).toBe("MANUAL_UPLOAD");
    expect(row?.storageKey).toBe(body.key);
    expect(row?.mime).toBe("audio/mpeg");
    expect(row?.version).toBe(1);
  });

  it("rejects a path-traversal filename with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/music/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "../../evil.mp3", mime: "audio/mpeg" }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadMusic(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 (not 403) when a second user requests another user's project", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/music/upload`, {
        method: "POST",
        body: JSON.stringify({ filename: "track2.mp3", mime: "audio/mpeg" }),
        headers: { "content-type": "application/json" },
      });

      const res = await uploadMusic(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
