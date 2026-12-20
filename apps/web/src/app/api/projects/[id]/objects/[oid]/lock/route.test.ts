import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as lockObject } from "./route";

vi.mock("../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test -- objects`), mirroring
 * `characters/[cid]/lock/route.test.ts` one-for-one, rescoped to
 * StoryObject/OBJECT_IMAGE, plus a cross-type confusion check against a
 * CHARACTER_IMAGE asset.
 *
 * Covers the brief's Test/evidence line for `lock`: 200 + persisted
 * `lockedAssetId`, 404 when `assetId` belongs to a different object, 404
 * for a character's CHARACTER_IMAGE asset, 404 for another project's
 * object asset, 404 cross-user.
 */
describe("POST /api/projects/:id/objects/:oid/lock", () => {
  let userId: string;
  let projectId: string;
  let objectId: string;
  let otherObjectId: string;
  let characterId: string;
  let assetId: string;
  let otherObjectAssetId: string;
  let characterAssetId: string;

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
        title: "Task 8 objects lock test project",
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

    otherObjectId = randomUUID();
    await prisma.storyObject.create({
      data: {
        id: otherObjectId,
        projectId,
        slug: "o2",
        name: "Object Two",
        nameEn: "Object Two",
        kind: "prop",
        description: "d",
        imagePrompt: "p",
        visualAnchor: "v",
        order: 1,
      },
    });

    characterId = randomUUID();
    await prisma.character.create({
      data: {
        id: characterId,
        projectId,
        slug: "c1",
        name: "Character One",
        role: "protagonist",
        description: "d",
        imagePrompt: "p",
        visualAnchor: "v",
        order: 0,
      },
    });

    assetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: assetId,
        projectId,
        objectId,
        kind: "OBJECT_IMAGE",
        source: "GENERATED",
        storageKey: `projects/${projectId}/objects/${objectId}/take.png`,
        mime: "image/png",
        inputHash: "hash1",
        params: {},
        version: 1,
      },
    });

    otherObjectAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: otherObjectAssetId,
        projectId,
        objectId: otherObjectId,
        kind: "OBJECT_IMAGE",
        source: "GENERATED",
        storageKey: `projects/${projectId}/objects/${otherObjectId}/take.png`,
        mime: "image/png",
        inputHash: "hash2",
        params: {},
        version: 1,
      },
    });

    characterAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: characterAssetId,
        projectId,
        characterId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        storageKey: `projects/${projectId}/characters/${characterId}/take.png`,
        mime: "image/png",
        inputHash: "hash3",
        params: {},
        version: 1,
      },
    });
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.storyObject.deleteMany({ where: { projectId } });
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/lock`, {
      method: "POST",
      body: JSON.stringify({ assetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await lockObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(401);
  });

  it("locks the asset and persists lockedAssetId (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/lock`, {
      method: "POST",
      body: JSON.stringify({ assetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await lockObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.object.lockedAssetId).toBe(assetId);

    const row = await prisma.storyObject.findUnique({ where: { id: objectId } });
    expect(row?.lockedAssetId).toBe(assetId);
  });

  it("returns 404 when assetId belongs to a different object", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/lock`, {
      method: "POST",
      body: JSON.stringify({ assetId: otherObjectAssetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await lockObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("NOT_FOUND");
  });

  it("returns 404 when assetId belongs to a character's CHARACTER_IMAGE asset (cross-type confusion)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/lock`, {
      method: "POST",
      body: JSON.stringify({ assetId: characterAssetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await lockObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("NOT_FOUND");
  });

  it("returns 404 for another project's object asset", async () => {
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
    const otherProjectObjectId = randomUUID();
    await prisma.storyObject.create({
      data: {
        id: otherProjectObjectId,
        projectId: otherProjectId,
        slug: "o1",
        name: "Other project object",
        nameEn: "Other project object",
        kind: "prop",
        description: "d",
        imagePrompt: "p",
        visualAnchor: "v",
        order: 0,
      },
    });
    const otherProjectAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: otherProjectAssetId,
        projectId: otherProjectId,
        objectId: otherProjectObjectId,
        kind: "OBJECT_IMAGE",
        source: "GENERATED",
        storageKey: `projects/${otherProjectId}/objects/${otherProjectObjectId}/take.png`,
        mime: "image/png",
        inputHash: "hash4",
        params: {},
        version: 1,
      },
    });

    try {
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/lock`, {
        method: "POST",
        body: JSON.stringify({ assetId: otherProjectAssetId }),
        headers: { "content-type": "application/json" },
      });

      const res = await lockObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.asset.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.storyObject.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });

  it("returns 404 (not 403) when a second user requests another user's object", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/objects/${objectId}/lock`, {
        method: "POST",
        body: JSON.stringify({ assetId }),
        headers: { "content-type": "application/json" },
      });

      const res = await lockObject(req, { params: Promise.resolve({ id: projectId, oid: objectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
