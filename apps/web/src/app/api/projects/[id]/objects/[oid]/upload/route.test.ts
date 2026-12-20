import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as uploadObjectImage } from "./route";

vi.mock("../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + MinIO (brief's
 * Command: `pnpm --filter @storyreel/web test -- objects`), mirroring
 * `characters/[cid]/upload/route.test.ts` one-for-one, rescoped to
 * StoryObject/OBJECT_IMAGE.
 *
 * Covers the brief's Test/evidence line for `upload`: 200 + Asset row with
 * `objectId` set, 400 path-traversal filename, 404 cross-user, 404 for
 * another project's oid.
 */
describe("POST /api/projects/:id/objects/:oid/upload", () => {
  let userId: string;
  let projectId: string;
  let objectId: string;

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
        title: "Task 8 objects upload test project",
        status: "STORY_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    objectId = randomUUID();
    await prisma.storyObject.create({
      data: {
        id: objectId,
        projectId,
        slug: "o1",
        name: "Object One",
        nameEn: "Object One",
        kind: "prop",
        description: "d",
        imagePrompt: "p",
        visualAnchor: "v",
        order: 0,
      },
    });
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.storyObject.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "take.png", mime: "image/png", width: 800, height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadObjectImage(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(401);
  });

  it("creates a queryable OBJECT_IMAGE/MANUAL_UPLOAD Asset row and returns a presigned URL (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "take.png", mime: "image/png", width: 1024, height: 768 }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadObjectImage(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key).toMatch(new RegExp(`^projects/${projectId}/objects/${objectId}/uploads/`));
    expect(typeof body.url).toBe("string");
    expect(typeof body.assetId).toBe("string");

    const row = await prisma.asset.findUnique({ where: { id: body.assetId } });
    expect(row).not.toBeNull();
    expect(row?.objectId).toBe(objectId);
    expect(row?.kind).toBe("OBJECT_IMAGE");
    expect(row?.source).toBe("MANUAL_UPLOAD");
    expect(row?.storageKey).toBe(body.key);
    expect(row?.width).toBe(1024);
    expect(row?.height).toBe(768);
    expect(row?.version).toBe(1);
  });

  it("rejects a path-traversal filename with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "../evil.png", mime: "image/png", width: 800, height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadObjectImage(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("rejects a filename containing a path separator with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "a/b.png", mime: "image/png", width: 800, height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadObjectImage(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 (not 403) when a second user requests another user's object", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/upload`, {
        method: "POST",
        body: JSON.stringify({ filename: "take2.png", mime: "image/png", width: 800, height: 600 }),
        headers: { "content-type": "application/json" },
      });

      const res = await uploadObjectImage(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 404 for an oid that belongs to a different project", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const otherProjectId = randomUUID();
    await prisma.project.create({
      data: {
        id: otherProjectId,
        userId,
        title: "Other project",
        status: "STORY_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });
    const otherObjectId = randomUUID();
    await prisma.storyObject.create({
      data: {
        id: otherObjectId,
        projectId: otherProjectId,
        slug: "o1",
        name: "Other object",
        nameEn: "Other object",
        kind: "prop",
        description: "d",
        imagePrompt: "p",
        visualAnchor: "v",
        order: 0,
      },
    });

    try {
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${otherObjectId}/upload`, {
        method: "POST",
        body: JSON.stringify({ filename: "take3.png", mime: "image/png", width: 800, height: 600 }),
        headers: { "content-type": "application/json" },
      });

      const res = await uploadObjectImage(req, { params: Promise.resolve({ id: projectId, oid: otherObjectId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.storyObject.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });
});
