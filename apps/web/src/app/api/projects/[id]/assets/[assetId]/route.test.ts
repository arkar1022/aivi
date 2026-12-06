import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { GET as getAsset } from "./route";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + MinIO (brief's
 * Command: `pnpm --filter @storyreel/web test`). This route was added by
 * the Lead while reviewing Task 5 (M3 Images) — without it, no generated
 * or uploaded `Asset` is viewable anywhere in the app. Same cross-user
 * 404-not-403 shape as every other per-project route in this repo.
 */
describe("GET /api/projects/:id/assets/:assetId", () => {
  let userId: string;
  let projectId: string;
  let characterId: string;
  let assetId: string;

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
        title: "Asset route test project",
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
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/assets/${assetId}`);
    const res = await getAsset(req, { params: Promise.resolve({ id: projectId, assetId }) });
    expect(res.status).toBe(401);
  });

  it("307-redirects to a presigned GET URL for the owner", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/assets/${assetId}`);
    const res = await getAsset(req, { params: Promise.resolve({ id: projectId, assetId }) });
    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toBeTruthy();
    expect(location).toMatch(/^https?:\/\//);
    expect(location).toContain(`projects/${projectId}/characters/${characterId}/take.png`);
  });

  it("returns 404 when the assetId does not exist in this project", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/assets/${randomUUID()}`);
    const res = await getAsset(req, { params: Promise.resolve({ id: projectId, assetId: randomUUID() }) });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("NOT_FOUND");
  });

  it("returns 404 (not 403) when a second user requests another user's project's asset", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/assets/${assetId}`);
      const res = await getAsset(req, { params: Promise.resolve({ id: projectId, assetId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
