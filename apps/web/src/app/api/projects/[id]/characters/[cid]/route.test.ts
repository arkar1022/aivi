import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { PATCH as patchCharacter } from "./route";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test`), same shape as `route.test.ts`'s
 * existing cross-user assertions for `references`/`story/generate`/
 * `scenes/generate` (404 NOT_FOUND, never 403, for a non-owner).
 */
describe("PATCH /api/projects/:id/characters/:cid", () => {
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
        title: "Task 6 test project",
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
        name: "Original name",
        role: "protagonist",
        description: "Original description",
        imagePrompt: "Original image prompt",
        visualAnchor: "Original visual anchor",
        order: 0,
      },
    });
  });

  afterAll(async () => {
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated PATCH with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}`, {
      method: "PATCH",
      body: JSON.stringify({ imagePrompt: "x" }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(401);
  });

  it("persists an imagePrompt edit for the owner (200, row updated)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}`, {
      method: "PATCH",
      body: JSON.stringify({ imagePrompt: "Updated image prompt" }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.character.imagePrompt).toBe("Updated image prompt");

    const row = await prisma.character.findUnique({ where: { id: characterId } });
    expect(row?.imagePrompt).toBe("Updated image prompt");
    // Untouched fields survive the partial update.
    expect(row?.name).toBe("Original name");
  });

  it("returns 404 (not 403) when a second user requests another user's character", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}`, {
        method: "PATCH",
        body: JSON.stringify({ imagePrompt: "Hijacked" }),
        headers: { "content-type": "application/json" },
      });

      const res = await patchCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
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
      // Owner of `projectId`, but the cid belongs to `otherProjectId` —
      // same owner, wrong project: the route must still 404, not update.
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${otherCharacterId}`, {
        method: "PATCH",
        body: JSON.stringify({ imagePrompt: "Hijacked" }),
        headers: { "content-type": "application/json" },
      });

      const res = await patchCharacter(req, { params: Promise.resolve({ id: projectId, cid: otherCharacterId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.character.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });

  it("rejects a wrong-typed field with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/characters/${characterId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: 123 }),
      headers: { "content-type": "application/json" },
    });

    const res = await patchCharacter(req, { params: Promise.resolve({ id: projectId, cid: characterId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });
});
