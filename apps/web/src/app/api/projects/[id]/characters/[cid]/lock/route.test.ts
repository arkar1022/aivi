import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as lockCharacter } from "./route";

vi.mock("../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test`), same shape as
 * `characters/[cid]/route.test.ts`'s cross-user assertions.
 *
 * Covers the brief's Test/evidence line for `lock`: 200 + persisted
 * `lockedAssetId`, 404 when `assetId` belongs to a different character,
 * 404 cross-user.
 */
describe("POST /api/projects/:id/characters/:cid/lock", () => {
  let userId: string;
  let projectId: string;
  let characterId: string;
  let otherCharacterId: string;
  let assetId: string;
  let otherCharacterAssetId: string;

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
        title: "Task 5 lock test project",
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

    otherCharacterId = randomUUID();
    await prisma.character.create({
      data: {
        id: otherCharacterId,
        projectId,
        slug: "c2",
        name: "Character Two",
        role: "sidekick",
        description: "d",
        imagePrompt: "p",
        visualAnchor: "v",
        order: 1,
      },
    });

    assetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: assetId,
        projectId,
        characterId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        storageKey: `projects/${projectId}/characters/${characterId}/take.png`,
        mime: "image/png",
        inputHash: "hash1",
        params: {},
        version: 1,
      },
    });

    otherCharacterAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: otherCharacterAssetId,
        projectId,
        characterId: otherCharacterId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        storageKey: `projects/${projectId}/characters/${otherCharacterId}/take.png`,
        mime: "image/png",
        inputHash: "hash2",
        params: {},
        version: 1,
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
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/lock`, {
      method: "POST",
      body: JSON.stringify({ assetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await lockCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(401);
  });

  it("locks the asset and persists lockedAssetId (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/lock`, {
      method: "POST",
      body: JSON.stringify({ assetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await lockCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.character.lockedAssetId).toBe(assetId);

    const row = await prisma.character.findUnique({ where: { id: characterId } });
    expect(row?.lockedAssetId).toBe(assetId);
  });

  it("returns 404 when assetId belongs to a different character", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/lock`, {
      method: "POST",
      body: JSON.stringify({ assetId: otherCharacterAssetId }),
      headers: { "content-type": "application/json" },
    });

    const res = await lockCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("NOT_FOUND");
  });

  it("returns 404 (not 403) when a second user requests another user's character", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}/lock`, {
        method: "POST",
        body: JSON.stringify({ assetId }),
        headers: { "content-type": "application/json" },
      });

      const res = await lockCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
