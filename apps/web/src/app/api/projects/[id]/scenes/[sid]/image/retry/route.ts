import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Queue } from "bullmq";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../auth";
import { createConnection } from "../../../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/scenes/:sid/image/retry (ARCHITECTURE.md §11
 * `{ editPrompt?, provider? }`; `provider` selection is out of scope here,
 * always the default priority order per the brief's Change line).
 * `requireProjectOwner` runs against the route's own `:id`, then the
 * `Scene` lookup is scoped to that same project id (`sid` from another
 * project 404s), matching `scenes/[sid]/route.ts`'s PATCH.
 *
 * When `editPrompt` is present, `Scene.imagePrompt` is updated before
 * re-enqueueing so the next `processSceneImage` run (task-06) builds its
 * prompt from the edited text. Unlike `scenes/run/route.ts`'s first-
 * generation idempotency key (`sha256("SCENE_IMAGE:${sceneId}")`, which
 * dedupes repeat calls against the same prior Job), a retry is deliberately
 * keyed with a fresh `randomUUID()` per call so it is NEVER deduped against
 * the prior job -- the brief's Change line is explicit that a retry must
 * always enqueue a new Job, even with an unchanged prompt.
 */
const bodySchema = z.object({
  editPrompt: z.string().optional(),
});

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

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  if (parsed.data.editPrompt !== undefined) {
    await prisma.scene.update({ where: { id: sceneId }, data: { imagePrompt: parsed.data.editPrompt } });
  }

  await prisma.scene.update({ where: { id: sceneId }, data: { imageStatus: "QUEUED" } });

  const idempotencyKey = createHash("sha256")
    .update(`SCENE_IMAGE:${sceneId}:${randomUUID()}`)
    .digest("hex");

  const jobId = randomUUID();
  const job = await prisma.job.create({
    data: {
      id: jobId,
      projectId,
      sceneId,
      type: "SCENE_IMAGE",
      status: "QUEUED",
      maxAttempts: 4,
      idempotencyKey,
    },
  });

  const queue = new Queue("scene-image", { connection: createConnection() });
  await queue.add("scene-image-job", { jobId, projectId, sceneId });

  return NextResponse.json({ job }, { status: 202 });
}
