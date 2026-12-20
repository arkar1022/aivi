import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as generateRoute } from "./route";
import { getObjectImageQueue } from "../../../../../../lib/queueClient";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres/Redis (brief's
 * Command: `pnpm --filter @storyreel/web test -- objects`), mirroring
 * `characters/generate/route.test.ts` one-for-one, rescoped to
 * StoryObject/OBJECT_IMAGE.
 */
describe("POST /api/projects/:id/objects/generate", () => {
  let userId: string;
  const projectIds: string[] = [];

  function makeRequest(projectId: string, body: unknown = {}): NextRequest {
    return new NextRequest(`http://localhost/api/projects/${projectId}/objects/generate`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  beforeAll(async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, role: "USER" } });
  });

  afterAll(async () => {
    // Deleted before Job: a live local worker process (this repo's own dev
    // convention, `pnpm dev`, not containerized) may have already picked up
    // one of these real BullMQ-enqueued jobs and appended a JobEvent row,
    // which would otherwise foreign-key-violate a plain Job delete.
    await prisma.jobEvent.deleteMany({ where: { job: { projectId: { in: projectIds } } } });
    await prisma.job.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.usageLedger.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.storyObject.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    await getObjectImageQueue().close();
  });

  async function createProject(budgetCapUsd: number | null): Promise<string> {
    const projectId = randomUUID();
    projectIds.push(projectId);
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 8 objects budget test project",
        status: "CHARACTERS_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        budgetCapUsd: budgetCapUsd ?? undefined,
      },
    });
    await prisma.storyObject.create({
      data: {
        id: randomUUID(),
        projectId,
        slug: "o1",
        name: "Test Object",
        nameEn: "Test Object",
        kind: "prop",
        description: "a test object",
        imagePrompt: "an object",
        visualAnchor: "anchor",
        order: 0,
      },
    });
    return projectId;
  }

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const projectId = await createProject(null);

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(401);
  });

  it("returns 404 (not 403) when a second user requests another user's project", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({ data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" } });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const projectId = await createProject(null);

      const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 402 BUDGET_EXCEEDED and creates no Job when the project is at/over its budget cap", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject(10);
    await prisma.usageLedger.create({
      data: { id: randomUUID(), projectId, provider: "gemini", unitType: "image", units: 1, costUsd: 10 },
    });

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error).toBe("BUDGET_EXCEEDED");
    expect(body.spentUsd).toBe(10);
    expect(body.capUsd).toBe(10);

    const jobs = await prisma.job.findMany({ where: { projectId } });
    expect(jobs).toHaveLength(0);
  });

  it("creates an OBJECT_IMAGE Job when the project is under its budget cap (202)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject(10);
    await prisma.usageLedger.create({
      data: { id: randomUUID(), projectId, provider: "gemini", unitType: "image", units: 1, costUsd: 1 },
    });

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0].type).toBe("OBJECT_IMAGE");
  });

  it("returns 429 RATE_LIMITED and creates no Job when the concurrent-pipeline limit is reached", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject(null);

    // getConcurrentPipelineStatus counts DISTINCT active projects for this
    // user, not raw Job rows — seed enough other distinct projects (each
    // with one in-flight job) to hit the default limit (3) regardless of
    // how many active projects earlier tests in this file already left.
    const existingActiveProjects = await prisma.job.findMany({
      where: { status: { in: ["QUEUED", "RUNNING"] }, project: { userId } },
      distinct: ["projectId"],
      select: { projectId: true },
    });
    const existing = existingActiveProjects.length;
    for (let i = existing; i < 3; i++) {
      const fillerProjectId = await createProject(null);
      await prisma.job.create({
        data: {
          id: randomUUID(),
          projectId: fillerProjectId,
          type: "STORY_PLAN",
          status: "QUEUED",
          maxAttempts: 3,
          idempotencyKey: randomUUID(),
        },
      });
    }
    const jobCountBefore = await prisma.job.count({ where: { projectId } });

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toBe("RATE_LIMITED");
    expect(body.reason).toBe("concurrent_pipelines");

    const jobCountAfter = await prisma.job.count({ where: { projectId } });
    expect(jobCountAfter).toBe(jobCountBefore);
    const objectImageJobs = await prisma.job.findMany({ where: { projectId, type: "OBJECT_IMAGE" } });
    expect(objectImageJobs).toHaveLength(0);
  });
});
