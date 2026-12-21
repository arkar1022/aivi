import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { getRenderQueue, getZipQueue } from "../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/export (ARCHITECTURE.md §11 "enqueue
 * RENDER"/"ZIP": `{ type: "mp4"|"zip", options }`). Both branches are built:
 * `"mp4"` (Task 3) enqueues a `Job{type:"RENDER"}` onto `getRenderQueue()`;
 * `"zip"` (Task 4) enqueues a `Job{type:"ZIP"}` onto `getZipQueue()`.
 *
 * `options.resolution`/`burnSubtitles`/`includeMusic` mirror
 * `RenderOptions` (packages/core/src/media/renderEdl.ts, Task 2) field for
 * field -- the "mp4" branch only; a ZIP archives whatever assets exist
 * today and takes no `options`.
 *
 * "mp4" requires `Project.edl` to already exist (set by `POST /edl/assemble`
 * or `PUT /edl`) -- 400 `NO_EDL` otherwise, same "reject before creating a
 * Job" shape every other generation route uses (e.g. a scene with no
 * selectedImageId never gets a VIDEO_CLIP job queued for it). "zip" has no
 * such requirement (see its own idempotency-key comment below).
 *
 * "mp4" idempotency key is `sha256(RENDER:projectId:edlJSON:optionsJSON)`
 * (`scenes/run/route.ts`'s own `sha256(KIND:sceneId[:randomUUID()])`
 * convention, extended here with the EDL + options payload instead of a
 * scene id, per the brief's Change line: "a hash of `project.edl` + the
 * posted `options`") so an identical re-export with identical options and
 * an unchanged EDL dedupes to the same `Job` row rather than re-rendering.
 */
const exportBodySchema = z.object({
  type: z.union([z.literal("mp4"), z.literal("zip")]),
  options: z
    .object({
      resolution: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
      burnSubtitles: z.boolean().optional(),
      includeMusic: z.boolean().optional(),
    })
    .optional(),
});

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

  const parsed = exportBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const { type, options } = parsed.data;
  const project = access.project;

  if (type === "mp4") {
    if (project.edl == null) {
      return NextResponse.json({ error: "NO_EDL" }, { status: 400 });
    }

    // Bump the render revision when baked-in output semantics change so old
    // completed MP4 jobs cannot mask fixes (such as subtitle burn-in).
    const renderRequestKey = createHash("sha256")
      .update(`RENDER:subtitle-burn-v3:${projectId}:${JSON.stringify(project.edl)}:${JSON.stringify(options ?? {})}`)
      .digest("hex");

    let idempotencyKey = renderRequestKey;
    const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
    if (existing?.status === "QUEUED" || existing?.status === "RUNNING") {
      return NextResponse.json({ jobId: existing.id, status: existing.status });
    }
    if (existing?.status === "SUCCEEDED") {
      const renderedAsset = await prisma.asset.findFirst({
        where: { projectId, kind: "RENDER", inputHash: existing.id },
        select: { id: true },
      });
      if (renderedAsset) {
        return NextResponse.json({ jobId: existing.id, status: "SUCCEEDED", assetId: renderedAsset.id });
      }
      idempotencyKey = `${renderRequestKey}:retry:${randomUUID()}`;
    } else if (existing) {
      // A failed render can be retried without requiring the user to edit the EDL.
      idempotencyKey = `${renderRequestKey}:retry:${randomUUID()}`;
    }

    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "RENDER",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey,
      },
    });

    const renderQueue = getRenderQueue();
    await renderQueue.add("render-job", { jobId, projectId, options });

    return NextResponse.json({ jobId, status: "QUEUED" });
  }

  // type === "zip" (Task 4): no EDL requirement -- a ZIP reflects "whatever
  // assets exist today" (brief's own framing), so unlike "mp4" above there's
  // no `project.edl == null` gate. Idempotency key:
  // `ZIP:projectId:updatedAt:assetCount:maxAssetCreatedAt`. `Project.updatedAt`
  // alone doesn't change when a sibling Scene/Asset row is inserted or
  // updated (e.g. a new scene image/clip/audio finishes generating, or a new
  // render completes) -- only on a direct write to the `Project` row itself
  // (e.g. an `edl`/`story` field update). Folding in a cheap aggregate over
  // `Asset` (count + max createdAt) makes the key change whenever a project
  // asset is added or replaced, even with no intervening Project-row write,
  // so "regenerate a scene asset, then re-export a ZIP" produces a fresh Job
  // instead of silently dedupe-returning the old archive.
  const assetAggregate = await prisma.asset.aggregate({
    where: { projectId },
    _count: { id: true },
    _max: { createdAt: true },
  });
  const idempotencyKey = createHash("sha256")
    .update(
      `ZIP:${projectId}:${project.updatedAt.toISOString()}:${assetAggregate._count.id}:${assetAggregate._max.createdAt?.toISOString() ?? ""}`,
    )
    .digest("hex");

  const existingZipJob = await prisma.job.findUnique({ where: { idempotencyKey } });
  if (existingZipJob) {
    return NextResponse.json({ jobId: existingZipJob.id });
  }

  const zipJobId = randomUUID();
  await prisma.job.create({
    data: {
      id: zipJobId,
      projectId,
      type: "ZIP",
      status: "QUEUED",
      maxAttempts: 4,
      idempotencyKey,
    },
  });

  const zipQueue = getZipQueue();
  await zipQueue.add("zip-job", { jobId: zipJobId, projectId });

  return NextResponse.json({ jobId: zipJobId });
}
