import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Queue } from "bullmq";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { createConnection } from "../../../../../../lib/queueClient";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/characters/generate (ARCHITECTURE.md §11 "enqueue
 * CHARACTER_IMAGE"; Goal: `{ ids?: string[] }`, all-or-selected). Same
 * shape as `story/generate`/`scenes/generate`: `requireProjectOwner`, one
 * `Job{type:"CHARACTER_IMAGE"}` + enqueue per character -- but the
 * idempotency key is scoped per-character (`CHARACTER_IMAGE:${characterId}`),
 * not per-project, since characters can be regenerated independently of
 * one another (apps/worker/src/processors/characterImage.ts's own
 * inputHash dedupe then decides whether a re-run actually spends a
 * provider call).
 *
 * Enqueues onto the `character-image` BullMQ queue (apps/worker/src/queues.ts
 * `QUEUE_NAMES`, already named since M1) -- a separate `Queue` instance from
 * `queueClient.ts`'s `story` queue since this route targets a different
 * queue name; `createConnection` is reused as-is (no `queueClient.ts` edit
 * needed for a second queue name).
 */
const bodySchema = z.object({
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

  const characters = await prisma.character.findMany({
    where: {
      projectId,
      ...(parsed.data.ids ? { id: { in: parsed.data.ids } } : {}),
    },
    orderBy: { order: "asc" },
  });

  const queue = new Queue("character-image", { connection: createConnection() });

  const jobs = await Promise.all(
    characters.map(async (character) => {
      const idempotencyKey = createHash("sha256").update(`CHARACTER_IMAGE:${character.id}`).digest("hex");

      const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
      if (existing) {
        return existing;
      }

      const jobId = randomUUID();
      const job = await prisma.job.create({
        data: {
          id: jobId,
          projectId,
          type: "CHARACTER_IMAGE",
          status: "QUEUED",
          maxAttempts: 4,
          idempotencyKey,
        },
      });

      await queue.add("character-image-job", { jobId, projectId, characterId: character.id });

      return job;
    }),
  );

  return NextResponse.json({ jobs }, { status: 202 });
}
