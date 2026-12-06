import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as presignReference } from "./route";

vi.mock("../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + MinIO (brief's
 * Command: `pnpm --filter @storyreel/web test`), same shape as
 * `characters/[cid]/route.test.ts` -- a dedicated test file for this
 * route, alongside `projects/route.test.ts`'s own (lighter) references
 * assertion kept passing against the new response shape.
 *
 * Covers Task 1's Test/evidence line: 200 + a real ReferenceImage row
 * persisted with the posted tag/width/height, 404 cross-user, and 400 on
 * a missing/invalid width/height.
 */
describe("POST /api/projects/:id/references", () => {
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
        title: "Task 1 references test project",
        status: "DRAFT",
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
    await prisma.referenceImage.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "ref.png", mime: "image/png", width: 800, height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(401);
  });

  it("creates a queryable ReferenceImage row with the posted tag/width/height (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "ref.png", mime: "image/png", tag: "CHARACTER", width: 1024, height: 768 }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key).toMatch(new RegExp(`^projects/${projectId}/refs/`));
    expect(typeof body.url).toBe("string");
    expect(typeof body.referenceImageId).toBe("string");

    const row = await prisma.referenceImage.findUnique({ where: { id: body.referenceImageId } });
    expect(row).not.toBeNull();
    expect(row?.projectId).toBe(projectId);
    expect(row?.storageKey).toBe(body.key);
    expect(row?.tag).toBe("CHARACTER");
    expect(row?.width).toBe(1024);
    expect(row?.height).toBe(768);

    // storyPlan.ts's existing prisma.referenceImage.findMany(...) now
    // returns this real row for the project.
    const rows = await prisma.referenceImage.findMany({ where: { projectId } });
    expect(rows.map((r) => r.id)).toContain(body.referenceImageId);
  });

  it("defaults tag to OTHER when omitted from the request body", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "ref2.png", mime: "image/png", width: 400, height: 300 }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();

    const row = await prisma.referenceImage.findUnique({ where: { id: body.referenceImageId } });
    expect(row?.tag).toBe("OTHER");
  });

  it("rejects a missing width with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "ref3.png", mime: "image/png", height: 600 }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("rejects an invalid (non-positive) height with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
      method: "POST",
      body: JSON.stringify({ filename: "ref4.png", mime: "image/png", width: 800, height: 0 }),
      headers: { "content-type": "application/json" },
    });

    const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 (not 403) when a second user requests another user's project's references", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/references`, {
        method: "POST",
        body: JSON.stringify({ filename: "ref5.png", mime: "image/png", width: 800, height: 600 }),
        headers: { "content-type": "application/json" },
      });

      const res = await presignReference(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
