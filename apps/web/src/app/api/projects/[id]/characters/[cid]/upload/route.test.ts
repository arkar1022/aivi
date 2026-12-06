import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as uploadCharacterImage } from "./route";

vi.mock("../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + MinIO (brief's
 * Command: `pnpm --filter @storyreel/web test`), same shape as
 * `references/route.test.ts`.
 *
 * Covers the brief's Test/evidence line for `upload`: 200 + presigned URL
 * + `Asset` row, 400 path-traversal filename, 404 cross-user.
 */
describe("POST /api/projects/:id/characters/:cid/upload", () => {
  let userId: string;
  let projectId: string;
  let characterId: string;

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
        title: "Task 5 upload test project",
        status: "STORY_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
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
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "take.png", mime: "image/png", width: 800, height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadCharacterImage(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(401);
  });

  it("creates a queryable CHARACTER_IMAGE/MANUAL_UPLOAD Asset row and returns a presigned URL (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "take.png", mime: "image/png", width: 1024, height: 768 }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadCharacterImage(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key).toMatch(new RegExp(`^projects/${projectId}/characters/${characterId}/uploads/`));
    expect(typeof body.url).toBe("string");
    expect(typeof body.assetId).toBe("string");

    const row = await prisma.asset.findUnique({ where: { id: body.assetId } });
    expect(row).not.toBeNull();
    expect(row?.characterId).toBe(characterId);
    expect(row?.kind).toBe("CHARACTER_IMAGE");
    expect(row?.source).toBe("MANUAL_UPLOAD");
    expect(row?.storageKey).toBe(body.key);
    expect(row?.width).toBe(1024);
    expect(row?.height).toBe(768);
    expect(row?.version).toBe(1);
  });

  it("rejects a path-traversal filename with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/upload`, {
      method: "POST",
      body: JSON.stringify({ filename: "../../evil.png", mime: "image/png", width: 800, height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await uploadCharacterImage(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 (not 403) when a second user requests another user's character", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/upload`, {
        method: "POST",
        body: JSON.stringify({ filename: "take2.png", mime: "image/png", width: 800, height: 600 }),
        headers: { "content-type": "application/json" },
      });

      const res = await uploadCharacterImage(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 404 for a cid that belongs to a different project", async () => {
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
    const otherCharacterId = randomUUID();
    await prisma.character.create({
      data: {
        id: otherCharacterId,
        projectId: otherProjectId,
        slug: "c1",
        name: "Other character",
        role: "protagonist",
        description: "d",
        imagePrompt: "p",
        visualAnchor: "v",
        order: 0,
      },
    });

    try {
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${otherCharacterId}/upload`, {
        method: "POST",
        body: JSON.stringify({ filename: "take3.png", mime: "image/png", width: 800, height: 600 }),
        headers: { "content-type": "application/json" },
      });

      const res = await uploadCharacterImage(req, { params: Promise.resolve({ id: projectId, cid: otherCharacterId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.character.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });
});
