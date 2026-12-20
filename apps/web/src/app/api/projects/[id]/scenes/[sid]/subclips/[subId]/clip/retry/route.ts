import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../../../auth";
import { checkBudget } from "../../../../../../../../../../lib/budget";
import { CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS, getConcurrentPipelineStatus } from "../../../../../../../../../../lib/rateLimit";
import { getVideoQueue } from "../../../../../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../../../../../lib/requireProjectAccess";

/** Retry a clip take for one owned subclip. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; sid: string; subId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, sid: sceneId, subId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const scene = await prisma.sceneSubClip.findFirst({ where: { id: subId, sceneId, scene: { projectId } } });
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

  const concurrency = await getConcurrentPipelineStatus(prisma, access.project.userId);
  if (!concurrency.allowed) {
    return NextResponse.json({
      error: "RATE_LIMITED", reason: "concurrent_pipelines", ...concurrency,
      retryAfterSeconds: CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS,
      message: `StoryReel's generation limit is ${concurrency.limit} active projects. ${concurrency.activePipelines} currently have generation work in progress. This is an app concurrency limit, not a video-credit limit.`,
    }, { status: 429 });
  }

  await prisma.sceneSubClip.update({ where: { id: subId }, data: { clipStatus: "QUEUED" } });

  const idempotencyKey = createHash("sha256")
    .update(`VIDEO_CLIP:${subId}:${randomUUID()}`)
    .digest("hex");

  const jobId = randomUUID();
  const job = await prisma.job.create({
    data: {
      id: jobId,
      projectId,
      sceneId,
      subClipId: subId,
      type: "VIDEO_CLIP",
      status: "QUEUED",
      maxAttempts: 4,
      idempotencyKey,
    },
  });

  const queue = getVideoQueue();
  await queue.add("video-job", { jobId, projectId, sceneId, subClipId: subId, forceRegenerate: true });

  return NextResponse.json({ job }, { status: 202 });
}
