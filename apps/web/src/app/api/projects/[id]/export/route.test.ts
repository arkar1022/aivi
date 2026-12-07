import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as exportRoute } from "./route";
import { getRenderQueue, getZipQueue } from "../../../../../lib/queueClient";

vi.mock("../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres/Redis (brief's
 * Command: `pnpm --filter @storyreel/web test`).
 *
 * Covers the brief's Test/evidence line for `export`: 400 `NO_EDL` when
 * `Project.edl` is null, 200 + `Job` created once an EDL exists, dedupe of
 * an identical re-export (same EDL + same `options`) to the same `Job`
 * idempotency key, and 401/404 cross-user as usual.
 */
describe("POST /api/projects/:id/export", () => {
  let userId: string;

  function makeRequest(projectId: string, body: unknown): NextRequest {
    return new NextRequest(`http://localhost/api/projects/${projectId}/export`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  beforeAll(async () => {
    userId = randomUUID();
    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.test`, role: "USER" },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    await getRenderQueue().close();
    await getZipQueue().close();
  });

  async function createProject(opts: { withEdl: boolean }): Promise<string> {
    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 3 export test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        edl: opts.withEdl
          ? {
              version: 3,
              fps: 24,
              width: 1280,
              height: 720,
              tracks: { video: [], voice: [], music: [], subtitle: [], overlay: [] },
              subtitleStyles: {},
            }
          : undefined,
      },
    });
    return projectId;
  }

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const projectId = await createProject({ withEdl: true });
    const res = await exportRoute(makeRequest(projectId, { type: "mp4" }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(401);
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("returns 400 NO_EDL when the project has no assembled EDL yet", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject({ withEdl: false });

    const res = await exportRoute(makeRequest(projectId, { type: "mp4" }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("NO_EDL");

    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("creates and enqueues a RENDER Job (200) once an EDL exists", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject({ withEdl: true });

    const res = await exportRoute(makeRequest(projectId, { type: "mp4", options: { burnSubtitles: false } }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobId).toBeDefined();

    const job = await prisma.job.findUniqueOrThrow({ where: { id: body.jobId } });
    expect(job.type).toBe("RENDER");
    expect(job.projectId).toBe(projectId);

    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("dedupes an identical re-export (same EDL + same options) to the same Job idempotency key", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject({ withEdl: true });
    const body = { type: "mp4" as const, options: { includeMusic: true } };

    const res1 = await exportRoute(makeRequest(projectId, body), { params: Promise.resolve({ id: projectId }) });
    const json1 = await res1.json();

    const res2 = await exportRoute(makeRequest(projectId, body), { params: Promise.resolve({ id: projectId }) });
    const json2 = await res2.json();

    expect(json2.jobId).toBe(json1.jobId);

    const jobs = await prisma.job.findMany({ where: { projectId, type: "RENDER" } });
    expect(jobs.length).toBe(1);

    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("returns 404 (not 403) when a second user requests another user's project", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({ data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" } });
    const projectId = await createProject({ withEdl: true });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const res = await exportRoute(makeRequest(projectId, { type: "mp4" }), {
        params: Promise.resolve({ id: projectId }),
      });
      expect(res.status).toBe(404);
      const resBody = await res.json();
      expect(resBody.error).toBe("NOT_FOUND");
    } finally {
      await prisma.project.deleteMany({ where: { id: projectId } });
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("creates and enqueues a ZIP Job (200) for type:\"zip\", with no EDL requirement", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject({ withEdl: false });

    const res = await exportRoute(makeRequest(projectId, { type: "zip" }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobId).toBeDefined();

    const job = await prisma.job.findUniqueOrThrow({ where: { id: body.jobId } });
    expect(job.type).toBe("ZIP");
    expect(job.projectId).toBe(projectId);

    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("returns 404 for a project id that doesn't exist", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const foreignId = randomUUID();
    const res = await exportRoute(makeRequest(foreignId, { type: "mp4" }), {
      params: Promise.resolve({ id: foreignId }),
    });
    expect(res.status).toBe(404);
  });
});
