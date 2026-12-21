import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as generateRoute } from "./route";
import { getCharacterImageQueue } from "../../../../../../lib/queueClient";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres/Redis (brief's
 * Command: `pnpm --filter @storyreel/web test`). Covers Task 1 (M8
 * Hardening)'s budget gate: 402 BUDGET_EXCEEDED + no new Job when the
 * project is at/over its budgetCapUsd, and a non-regression case proving a
 * project under cap (or with no cap) still creates a Job exactly as before.
 */
describe("POST /api/projects/:id/characters/generate", () => {
  let userId: string;
  const projectIds: string[] = [];

  function makeRequest(projectId: string, body: unknown = {}): NextRequest {
    return new NextRequest(`http://localhost/api/projects/${projectId}/characters/generate`, {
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
    await prisma.character.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    await getCharacterImageQueue().close();
  });

  async function createProject(budgetCapUsd: number | null): Promise<string> {
    const projectId = randomUUID();
    projectIds.push(projectId);
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 1 budget test project",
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
    await prisma.character.create({
      data: {
        id: randomUUID(),
        projectId,
        slug: "c1",
        name: "Test Character",
        role: "lead",
        description: "a test character",
        imagePrompt: "a character",
        visualAnchor: "anchor",
        order: 0,
      },
    });
    return projectId;
  }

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

  it("creates a CHARACTER_IMAGE Job when the project is under its budget cap (non-regression)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject(10);
    await prisma.usageLedger.create({
      data: { id: randomUUID(), projectId, provider: "gemini", unitType: "image", units: 1, costUsd: 1 },
    });

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0].type).toBe("CHARACTER_IMAGE");
  });

  it("creates a Job when the project has no budgetCapUsd set (non-regression)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject(null);

    const res = await generateRoute(makeRequest(projectId), { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.jobs).toHaveLength(1);
  });

  it("starts a new job when a character's prior Generate job failed", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject(null);
    const character = await prisma.character.findFirstOrThrow({ where: { projectId } });
    const failedId = randomUUID();
    await prisma.job.create({
      data: {
        id: failedId,
        projectId,
        type: "CHARACTER_IMAGE",
        status: "FAILED",
        maxAttempts: 4,
        idempotencyKey: createHash("sha256").update(`CHARACTER_IMAGE:${character.id}`).digest("hex"),
      },
    });

    const res = await generateRoute(makeRequest(projectId, { ids: [character.id] }), {
      params: Promise.resolve({ id: projectId }),
    });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0].id).not.toBe(failedId);
  });

  it("returns 429 RATE_LIMITED and creates no Job when the concurrent-pipeline limit is reached (Task 2)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const projectId = await createProject(null);

    // Seed enough in-flight (QUEUED/RUNNING) jobs for this user, across
    // whatever projects earlier tests in this file already created, to hit
    // the default concurrent-pipelines limit (3) regardless of test order.
    const existing = await prisma.job.count({
      where: { status: { in: ["QUEUED", "RUNNING"] }, project: { userId } },
    });
    for (let i = existing; i < 3; i++) {
      await prisma.job.create({
        data: {
          id: randomUUID(),
          projectId,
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
    const characterImageJobs = await prisma.job.findMany({ where: { projectId, type: "CHARACTER_IMAGE" } });
    expect(characterImageJobs).toHaveLength(0);
  });
});
