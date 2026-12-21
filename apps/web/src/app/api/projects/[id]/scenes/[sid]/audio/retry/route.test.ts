import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";

import { POST as retrySceneAudio } from "./route";

vi.mock("../../../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres + Redis (brief's
 * Command: `pnpm --filter @storyreel/web test`), same shape as
 * `image/retry/route.test.ts`.
 *
 * Covers the brief's Test/evidence line for `retry`: 200 + persisted
 * effect (a fresh, non-deduped Job), 404 cross-user, 404 for a
 * foreign-project `sid`.
 */
describe("POST /api/projects/:id/scenes/:sid/audio/retry", () => {
  let userId: string;
  let projectId: string;
  let sceneId: string;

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
        title: "Task 5 audio retry test project",
        status: "CHARACTERS_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    sceneId = randomUUID();
    await prisma.scene.create({
      data: {
        id: sceneId,
        projectId,
        index: 0,
        act: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "A forest clearing",
        voiceover: "Original voiceover",
        imagePrompt: "Original image prompt",
        motionPrompt: "Original motion prompt",
        shotType: "wide",
        mood: "calm",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });
  });

  afterAll(async () => {
    // The live local worker may have already picked up a job enqueued by an
    // earlier test in this file and written JobEvent rows for it, so those
    // must go before the Job rows that own them (JobEvent_jobId_fkey).
    await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });

    const res = await retrySceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(401);
  });

  it("enqueues a fresh, non-deduped Job and optionally updates voiceover (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const req1 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({ editVoiceover: "A new edited voiceover" }),
      headers: { "content-type": "application/json" },
    });
    const res1 = await retrySceneAudio(req1, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res1.status).toBe(202);
    const body1 = await res1.json();
    expect(body1.job.sceneId).toBe(sceneId);
    expect(body1.job.type).toBe("TTS");

    const sceneAfterFirst = await prisma.scene.findUnique({ where: { id: sceneId } });
    expect(sceneAfterFirst?.voiceover).toBe("A new edited voiceover");
    expect(sceneAfterFirst?.audioStatus).toBe("QUEUED");

    // A second retry call (no editVoiceover) must enqueue a SECOND, distinct
    // Job -- never deduped against the first retry's idempotency key, unlike
    // `scenes/run/route.ts`'s first-generation path.
    const req2 = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });
    const res2 = await retrySceneAudio(req2, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res2.status).toBe(202);
    const body2 = await res2.json();
    expect(body2.job.id).not.toBe(body1.job.id);

    const jobs = await prisma.job.findMany({ where: { sceneId, type: "TTS" } });
    expect(jobs.length).toBe(2);
    expect(new Set(jobs.map((j) => j.idempotencyKey)).size).toBe(2);
  });

  async function createBudgetedProjectWithScene(budgetCapUsd: number | null): Promise<{
    projectId: string;
    sceneId: string;
  }> {
    const pid = randomUUID();
    await prisma.project.create({
      data: {
        id: pid,
        userId,
        title: "Task 7 fix retry budget/rate-limit test project",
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
    const sid = randomUUID();
    await prisma.scene.create({
      data: {
        id: sid,
        projectId: pid,
        index: 0,
        act: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "A forest clearing",
        voiceover: "Original voiceover",
        imagePrompt: "Original image prompt",
        motionPrompt: "Original motion prompt",
        shotType: "wide",
        mood: "calm",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });
    return { projectId: pid, sceneId: sid };
  }

  // M8 Hardening fix-track-end finding 1: a retry is a job-creation route
  // like `scenes/run/route.ts`, so it needs the same budget/rate-limit
  // gates. Mirrors `scenes/run/route.test.ts`'s own 402/429 test shape.
  it("returns 402 BUDGET_EXCEEDED and creates no Job when the project is at/over its budget cap", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const { projectId: pid, sceneId: sid } = await createBudgetedProjectWithScene(1);
    await prisma.usageLedger.create({
      data: { id: randomUUID(), projectId: pid, provider: "elevenlabs", unitType: "audio", units: 1, costUsd: 1 },
    });

    const req = new NextRequest(`http://localhost/api/projects/${pid}/scenes/${sid}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });
    const res = await retrySceneAudio(req, { params: Promise.resolve({ id: pid, sid }) });
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.error).toBe("BUDGET_EXCEEDED");

    const jobs = await prisma.job.findMany({ where: { projectId: pid } });
    expect(jobs).toHaveLength(0);

    await prisma.usageLedger.deleteMany({ where: { projectId: pid } });
    await prisma.scene.deleteMany({ where: { projectId: pid } });
    await prisma.project.deleteMany({ where: { id: pid } });
  });

  it("returns 429 RATE_LIMITED and creates no Job when the concurrent-pipeline limit is reached", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const { projectId: pid, sceneId: sid } = await createBudgetedProjectWithScene(null);

    // checkConcurrentPipelines counts DISTINCT active projects (a single
    // Generate-all legitimately enqueues many jobs under one project), so
    // reaching the limit needs that many separate projects, not many jobs
    // on one project.
    const existing = (
      await prisma.job.findMany({
        where: { status: { in: ["QUEUED", "RUNNING"] }, project: { userId } },
        distinct: ["projectId"],
        select: { projectId: true },
      })
    ).length;
    const limit = 3;
    const fillerProjectIds: string[] = [];
    const seeded: string[] = [];
    for (let i = existing; i < limit; i++) {
      const fillerProjectId = randomUUID();
      fillerProjectIds.push(fillerProjectId);
      await prisma.project.create({
        data: {
          id: fillerProjectId,
          userId,
          title: "Rate limit filler project",
          status: "DRAFT",
          layout: "LANDSCAPE",
          style: "2D cartoon",
          targetSeconds: 30,
          genre: "folk tale",
          audience: "kids",
          brief: "A filler project to reach the concurrent-pipeline limit.",
        },
      });
      const seededId = randomUUID();
      seeded.push(seededId);
      await prisma.job.create({
        data: {
          id: seededId,
          projectId: fillerProjectId,
          type: "STORY_PLAN",
          status: "QUEUED",
          maxAttempts: 3,
          idempotencyKey: randomUUID(),
        },
      });
    }

    const req = new NextRequest(`http://localhost/api/projects/${pid}/scenes/${sid}/audio/retry`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });
    const res = await retrySceneAudio(req, { params: Promise.resolve({ id: pid, sid }) });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toBe("RATE_LIMITED");
    expect(body.reason).toBe("concurrent_pipelines");

    const ttsJobs = await prisma.job.findMany({ where: { projectId: pid, type: "TTS" } });
    expect(ttsJobs).toHaveLength(0);

    await prisma.job.deleteMany({ where: { id: { in: seeded } } });
    await prisma.project.deleteMany({ where: { id: { in: fillerProjectIds } } });
    await prisma.scene.deleteMany({ where: { projectId: pid } });
    await prisma.project.deleteMany({ where: { id: pid } });
  });

  it("returns 404 (not 403) when a second user requests another user's scene", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${sceneId}/audio/retry`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      });

      const res = await retrySceneAudio(req, { params: Promise.resolve({ id: projectId, sid: sceneId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 404 for a sid that belongs to a different project", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const otherProjectId = randomUUID();
    await prisma.project.create({
      data: {
        id: otherProjectId,
        userId,
        title: "Other project",
        status: "CHARACTERS_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });
    const otherSceneId = randomUUID();
    await prisma.scene.create({
      data: {
        id: otherSceneId,
        projectId: otherProjectId,
        index: 0,
        act: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "Another setting",
        voiceover: "v",
        imagePrompt: "p",
        motionPrompt: "m",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    try {
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/scenes/${otherSceneId}/audio/retry`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      });

      const res = await retrySceneAudio(req, { params: Promise.resolve({ id: projectId, sid: otherSceneId }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.scene.deleteMany({ where: { projectId: otherProjectId } });
      await prisma.project.deleteMany({ where: { id: otherProjectId } });
    }
  });
});
