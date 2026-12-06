import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Queue } from "bullmq";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { createConnection } from "../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/scenes/run (ARCHITECTURE.md §11 "enqueue
 * SCENE_IMAGE"; this task's Goal: `{ stages: ["image"], ids?: string[] }`).
 * `stages` is a literal-array per §11's spec even though only `"image"` is
 * implemented until M4/M5 add `"clip"`/`"audio"` -- `z.literal("image")`
 * rejects any other stage value as a 400 VALIDATION_ERROR, not a silent
 * no-op. Same shape as `characters/generate/route.ts`: `requireProjectOwner`,
 * all-or-selected `Scene` rows, one `Job{type:"SCENE_IMAGE"}` + enqueue per
 * scene, idempotency key scoped per-scene (`SCENE_IMAGE:${sceneId}`) so
 * scenes can be (re-)run independently of one another
 * (apps/worker/src/processors/sceneImage.ts's own inputHash dedupe then
 * decides whether a re-run actually spends a provider call). Enqueues onto
 * the `scene-image` BullMQ queue (apps/worker/src/queues.ts `QUEUE_NAMES`,
 * already named since M1) -- a separate `Queue` instance from
 * `queueClient.ts`'s `story` queue, same precedent as
 * `characters/generate/route.ts`'s own `character-image` queue.
 *
 * Each selected scene's `imageStatus` is set to `"QUEUED"` before the Job
 * row + enqueue (brief's Change line), so a client polling the project
 * state sees the queued state immediately rather than racing the worker's
 * own first `"RUNNING"` JobEvent.
 */
const bodySchema = z.object({
  stages: z.array(z.literal("image")),
  ids: z.array(z.string()).optional(),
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

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const scenes = await prisma.scene.findMany({
    where: {
      projectId,
      ...(parsed.data.ids ? { id: { in: parsed.data.ids } } : {}),
    },
    orderBy: { index: "asc" },
  });

  const queue = new Queue("scene-image", { connection: createConnection() });

  const jobs = await Promise.all(
    scenes.map(async (scene) => {
      const idempotencyKey = createHash("sha256").update(`SCENE_IMAGE:${scene.id}`).digest("hex");

      const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
      if (existing) {
        return existing;
      }

      await prisma.scene.update({ where: { id: scene.id }, data: { imageStatus: "QUEUED" } });

      const jobId = randomUUID();
      const job = await prisma.job.create({
        data: {
          id: jobId,
          projectId,
          sceneId: scene.id,
          type: "SCENE_IMAGE",
          status: "QUEUED",
          maxAttempts: 4,
          idempotencyKey,
        },
      });

      await queue.add("scene-image-job", { jobId, projectId, sceneId: scene.id });

      return job;
    }),
  );

  return NextResponse.json({ jobs }, { status: 202 });
}
