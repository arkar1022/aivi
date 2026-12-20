import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { PATCH as patchObject } from "./route";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test -- objects`), mirroring
 * `characters/[cid]/route.test.ts` one-for-one, rescoped to StoryObject.
 */
describe("PATCH /api/projects/:id/objects/:oid", () => {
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
        title: "Task 8 objects PATCH test project",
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
        name: "Original name",
        nameEn: "Original name",
        kind: "prop",
        description: "Original description",
        imagePrompt: "Original image prompt",
        visualAnchor: "Original visual anchor",
        order: 0,
      },
    });
  });

  afterAll(async () => {
    await prisma.storyObject.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated PATCH with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}`, {
      method: "PATCH",
      body: JSON.stringify({ imagePrompt: "x" }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(401);
  });

  it("persists an imagePrompt edit for the owner (200, row updated)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}`, {
      method: "PATCH",
      body: JSON.stringify({ imagePrompt: "Updated image prompt" }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.object.imagePrompt).toBe("Updated image prompt");

    const row = await prisma.storyObject.findUnique({ where: { id: objectId } });
    expect(row?.imagePrompt).toBe("Updated image prompt");
    // Untouched fields survive the partial update.
    expect(row?.name).toBe("Original name");
  });

  it("persists name/description/visualAnchor edits for the owner (200, row updated)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Updated name", description: "Updated description", visualAnchor: "Updated anchor" }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.object.name).toBe("Updated name");
    expect(body.object.description).toBe("Updated description");
    expect(body.object.visualAnchor).toBe("Updated anchor");

    const row = await prisma.storyObject.findUnique({ where: { id: objectId } });
    expect(row?.name).toBe("Updated name");
    expect(row?.description).toBe("Updated description");
    expect(row?.visualAnchor).toBe("Updated anchor");
  });

  it("returns 404 (not 403) when a second user requests another user's object", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}`, {
        method: "PATCH",
        body: JSON.stringify({ imagePrompt: "Hijacked" }),
        headers: { "content-type": "application/json" },
      });

      const res = await patchObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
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
      // Owner of `projectId`, but the oid belongs to `otherProjectId` —
      // same owner, wrong project: the route must still 404, not update.
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${otherObjectId}`, {
        method: "PATCH",
        body: JSON.stringify({ imagePrompt: "Hijacked" }),
        headers: { "content-type": "application/json" },
      });

      const res = await patchObject(req, { params: Promise.resolve({ id: projectId, oid: otherObjectId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.storyObject.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });

  it("rejects a wrong-typed field with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: 123 }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });
});
