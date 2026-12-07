import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../auth";
import { checkBudget } from "../../../../../../../../lib/budget";
import { checkConcurrentPipelines } from "../../../../../../../../lib/rateLimit";
import { getVideoQueue } from "../../../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/scenes/:sid/clip/retry (ARCHITECTURE.md §4.5
 * VIDEO_CLIP; mirrors `audio/retry/route.ts`'s own shape, swapped to the
 * `clip` slot per task-04's brief). Unlike `audio/retry`, a clip retry has
 * no `editVoiceover`-equivalent body field -- it's just "try again", so
 * this route takes no body at all.
 *
 * `requireProjectOwner` runs against the route's own `:id`, then the
 * `Scene` lookup is scoped to that same project id (`sid` from another
 * project 404s), matching `scenes/[sid]/route.ts`'s PATCH and the audio/
 * image routes.
 *
 * Like `audio/retry/route.ts` and `image/retry/route.ts`, the idempotency
 * key is a fresh `randomUUID()` per call so this retry is NEVER deduped
 * against a prior Job, and the enqueued payload carries
 * `forceRegenerate: true` so `videoClip.ts`'s own inputHash dedupe is
 * skipped on this path too. Enqueues via `queueClient.ts`'s
 * `getVideoQueue()` singleton (Task 3), never a fresh `Queue`/connection
 * per request.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; sid: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, sid: sceneId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const scene = await prisma.scene.findUnique({ where: { id: sceneId, projectId } });
  if (!scene) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  // M8 Hardening fix: a retry is as much a job-creation route as
  // scenes/run/route.ts, so it gets the same budget-first,
  // concurrent-pipelines-second gate, in the same order, before any Job is
  // created.
  const budget = await checkBudget(prisma, projectId);
  if (!budget.withinBudget) {
    return NextResponse.json(
      { error: "BUDGET_EXCEEDED", spentUsd: budget.spentUsd, capUsd: budget.capUsd },
      { status: 402 },
    );
  }

  const withinConcurrencyLimit = await checkConcurrentPipelines(prisma, access.project.userId);
  if (!withinConcurrencyLimit) {
    return NextResponse.json({ error: "RATE_LIMITED", reason: "concurrent_pipelines" }, { status: 429 });
  }

  await prisma.scene.update({ where: { id: sceneId }, data: { clipStatus: "QUEUED" } });

  const idempotencyKey = createHash("sha256")
    .update(`VIDEO_CLIP:${sceneId}:${randomUUID()}`)
    .digest("hex");

  const jobId = randomUUID();
  const job = await prisma.job.create({
    data: {
      id: jobId,
      projectId,
      sceneId,
      type: "VIDEO_CLIP",
      status: "QUEUED",
      maxAttempts: 4,
      idempotencyKey,
    },
  });

  const queue = getVideoQueue();
  await queue.add("video-job", { jobId, projectId, sceneId, forceRegenerate: true });

  return NextResponse.json({ job }, { status: 202 });
}
