import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { getRenderQueue } from "../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/export (ARCHITECTURE.md §11 "enqueue
 * RENDER"/"ZIP": `{ type: "mp4"|"zip", options }`). This task builds ONLY
 * the `"mp4"` branch -- `type: "zip"` is a real literal the schema accepts
 * (so a later task adding it is a schema-compatible addition, not a
 * breaking change) but isn't handled below; the `if (type === "mp4")`
 * branch returns before any `"zip"`-specific code would run, same
 * early-return extension point `scenes/run/route.ts`'s own stage-gated
 * `if (sceneImageQueue)` blocks use for an unhandled/future stage.
 *
 * `options.resolution`/`burnSubtitles`/`includeMusic` mirror
 * `RenderOptions` (packages/core/src/media/renderEdl.ts, Task 2) field for
 * field.
 *
 * Requires `Project.edl` to already exist (set by `POST /edl/assemble` or
 * `PUT /edl`) -- 400 `NO_EDL` otherwise, same "reject before creating a Job"
 * shape every other generation route uses (e.g. a scene with no
 * selectedImageId never gets a VIDEO_CLIP job queued for it).
 *
 * Idempotency key is `sha256(RENDER:projectId:edlJSON:optionsJSON)`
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

    const idempotencyKey = createHash("sha256")
      .update(`RENDER:${projectId}:${JSON.stringify(project.edl)}:${JSON.stringify(options ?? {})}`)
      .digest("hex");

    const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
    if (existing) {
      return NextResponse.json({ jobId: existing.id });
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

    return NextResponse.json({ jobId });
  }

  // type === "zip": not built in this task (see the module doc comment's
  // extension-point note). No fake/stub response -- a later task adds this
  // branch.
  return NextResponse.json({ error: "NOT_IMPLEMENTED" }, { status: 501 });
}
