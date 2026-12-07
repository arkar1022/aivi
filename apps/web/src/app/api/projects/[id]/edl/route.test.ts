import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";
import type { Edl } from "@storyreel/core";

import { PUT as putEdl } from "./route";

vi.mock("../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../auth";
const mockAuth = vi.mocked(auth);

const SAMPLE_EDL: Edl = {
  version: 3,
  fps: 24,
  width: 1280,
  height: 720,
  tracks: {
    video: [{ id: "v1", assetId: "clip_01", start: 0, in: 0, out: 5, speed: 1.0 }],
    voice: [{ id: "a1", assetId: "aud_01", start: 0.1, gainDb: 0 }],
    music: [],
    subtitle: [{ id: "s1", start: 0.1, end: 4.6, text: "hi", style: "default" }],
    overlay: [],
  },
  subtitleStyles: {
    default: { font: "Noto Sans Myanmar", size: 42, color: "#FFFFFF", outline: 3, position: "bottom" },
  },
};

function makeReq(projectId: string, body: unknown) {
  return new NextRequest(`http://localhost/api/projects/${projectId}/edl`, {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test`).
 *
 * Covers the brief's Test/evidence line for `edl` (PUT): 200 +
 * persisted-effect, 409 on a stale `version`, 400 for a malformed EDL
 * body, 404 cross-user.
 */
describe("PUT /api/projects/:id/edl", () => {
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
        title: "Task 2 edl save test project",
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
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated PUT with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = makeReq(projectId, { edl: SAMPLE_EDL, version: 1 });

    const res = await putEdl(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(401);
  });

  it("saves the posted EDL verbatim and increments version (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const before = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const req = makeReq(projectId, { edl: SAMPLE_EDL, version: before.version });

    const res = await putEdl(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.project.edl).toEqual(SAMPLE_EDL);
    expect(body.project.version).toBe(before.version + 1);

    const row = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    expect(row.edl).toEqual(SAMPLE_EDL);
    expect(row.version).toBe(before.version + 1);
  });

  it("returns 409 VERSION_CONFLICT on a stale version", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const current = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const staleVersion = current.version - 1;
    const req = makeReq(projectId, { edl: SAMPLE_EDL, version: staleVersion });

    const res = await putEdl(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("VERSION_CONFLICT");
  });

  it("rejects a malformed EDL body with 400 VALIDATION_ERROR", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req = makeReq(projectId, { edl: { version: 3 }, version: 1 });

    const res = await putEdl(req, { params: Promise.resolve({ id: projectId }) });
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
      const req = makeReq(projectId, { edl: SAMPLE_EDL, version: 1 });

      const res = await putEdl(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });
});
