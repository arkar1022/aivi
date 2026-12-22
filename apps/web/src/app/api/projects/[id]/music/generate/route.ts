import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { getStoryQueue } from "../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/music/generate -- enqueues a `Job{type:"MUSIC_CUE"}`
 * for the project, modeled directly on
 * `characters/generate/route.ts`'s auth/ownership/idempotency-key pattern
 * (Task 4, blocked by Task 3's `processMusicCue` + worker-dispatcher wiring).
 *
 * One job per project rather than per-character, so the idempotency key is
 * scoped `MUSIC_CUE:${projectId}` (same per-project scoping `story/generate`
 * uses for `STORY_PLAN`) -- a retry after a FAILED/CANCELLED job reuses a
 * fresh key suffixed with a `randomUUID()` uniquifier, same as
 * `characters/generate`'s own retry path, so the unique `idempotencyKey`
 * column never collides.
 *
 * Enqueues onto the `story` BullMQ queue (`getStoryQueue()`) -- the same
 * queue `STORY_PLAN`/`SCENE_SCRIPT` jobs use and the one the worker
 * dispatcher's `job.data.type` switch (apps/worker/src/index.ts) already
 * routes `"MUSIC_CUE"` through to `processMusicCue`, per Task 3's handoff.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const idempotencyKey = createHash("sha256").update(`MUSIC_CUE:${projectId}`).digest("hex");
  const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
  if (existing && existing.status !== "FAILED" && existing.status !== "CANCELLED") {
    return NextResponse.json({ job: existing }, { status: 200 });
  }

  const key = existing
    ? createHash("sha256").update(`MUSIC_CUE:${projectId}:${randomUUID()}`).digest("hex")
    : idempotencyKey;

  const jobId = randomUUID();
  const job = await prisma.job.create({
    data: {
      id: jobId,
      projectId,
      type: "MUSIC_CUE",
      status: "QUEUED",
      maxAttempts: 3,
      idempotencyKey: key,
    },
  });

  const queue = getStoryQueue();
  await queue.add("music-cue-job", { jobId, projectId, type: "MUSIC_CUE" }, { jobId });

  return NextResponse.json({ job }, { status: 202 });
}
