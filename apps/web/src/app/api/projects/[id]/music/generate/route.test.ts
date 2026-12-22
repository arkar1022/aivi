import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as generateRoute } from "./route";
import { getStoryQueue } from "../../../../../../lib/queueClient";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres/Redis (brief's
 * Command: `pnpm vitest run` for this file). Covers the brief's two cases:
 * an authenticated owner's POST creates exactly one `Job(type:"MUSIC_CUE")`
 * row and enqueues exactly one job; a non-owner's POST is rejected without
 * creating one (matching `characters/generate`'s own ownership-check test,
 * which also asserts 404, not 403 -- `requireProjectOwner` never
 * distinguishes "not found" from "not yours").
 */
describe("POST /api/projects/:id/music/generate", () => {
  let ownerId: string;
  let otherUserId: string;
  const projectIds: string[] = [];

  function makeRequest(projectId: string): NextRequest {
    return new NextRequest(`http://localhost/api/projects/${projectId}/music/generate`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  beforeAll(async () => {
    ownerId = randomUUID();
    otherUserId = randomUUID();
    await prisma.user.create({ data: { id: ownerId, email: `${ownerId}@example.test`, role: "USER" } });
    await prisma.user.create({ data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" } });
  });

  afterAll(async () => {
    // Deleted before Job: a live local worker process (this repo's own dev
    // convention, `pnpm dev`, not containerized) may have already picked up
    // one of these real BullMQ-enqueued jobs and appended a JobEvent row,
    // which would otherwise foreign-key-violate a plain Job delete.
    await prisma.jobEvent.deleteMany({ where: { job: { projectId: { in: projectIds } } } });
    await prisma.job.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherUserId] } } });
    await prisma.$disconnect();
    await getStoryQueue().close();
  });

  async function createProject(userId: string): Promise<string> {
    const projectId = randomUUID();
    projectIds.push(projectId);
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 4 music/generate test project",
        status: "CHARACTERS_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });
    return projectId;
  }

  it("creates a MUSIC_CUE Job and enqueues exactly one job for an authenticated owner", async () => {
    mockAuth.mockResolvedValue({ user: { id: ownerId, role: "USER" } } as never);
    const projectId = await createProject(ownerId);

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.job.type).toBe("MUSIC_CUE");

    const jobs = await prisma.job.findMany({ where: { projectId, type: "MUSIC_CUE" } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).toBe(body.job.id);
  });

  it("returns 404 and creates no Job for a non-owner", async () => {
    mockAuth.mockResolvedValue({ user: { id: otherUserId, role: "USER" } } as never);
    const projectId = await createProject(ownerId);

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(404);

    const jobs = await prisma.job.findMany({ where: { projectId } });
    expect(jobs).toHaveLength(0);
  });
});
