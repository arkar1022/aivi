import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { checkBudget } from "../../../../../../lib/budget";
import { CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS, getConcurrentPipelineStatus } from "../../../../../../lib/rateLimit";
import { getCharacterImageQueue } from "../../../../../../lib/queueClient";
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
 * `QUEUE_NAMES`, already named since M1) via `queueClient.ts`'s
 * `getCharacterImageQueue()` singleton (same shape as `getStoryQueue()`),
 * never a fresh `Queue`/connection per request.
 *
 * `force: true` (fix-track-end finding 4a) bypasses the per-character
 * idempotency-key reuse below: it always creates a fresh `Job` row (keyed
 * with a `randomUUID()` uniquifier, same pattern as
 * `scenes/[sid]/image/retry/route.ts`) and enqueues `forceRegenerate: true`
 * so `characterImage.ts`'s own inputHash dedupe is skipped too -- a
 * "Regenerate" click always produces a new take, while a plain "Generate"
 * (`force` false/omitted) keeps today's existing-Job-reuse behavior.
 */
const bodySchema = z.object({
  ids: z.array(z.string()).optional(),
  force: z.boolean().optional(),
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

  const budget = await checkBudget(prisma, projectId);
  if (!budget.withinBudget) {
    return NextResponse.json(
      { error: "BUDGET_EXCEEDED", spentUsd: budget.spentUsd, capUsd: budget.capUsd },
      { status: 402 },
    );
  }

  // Task 2 (M8 Hardening) rate-limit gate: concurrent pipelines, right after
  // Task 1's budget gate above (this task's own ordering choice: budget
  // first since an over-budget project should never also need a rate-limit
  // check; concurrent-pipelines second; consistent across all four routes).
  const concurrency = await getConcurrentPipelineStatus(prisma, access.project.userId);
  if (!concurrency.allowed) {
    return NextResponse.json({
      error: "RATE_LIMITED", reason: "concurrent_pipelines", ...concurrency,
      retryAfterSeconds: CONCURRENT_PIPELINE_RETRY_AFTER_SECONDS,
      message: `StoryReel's generation limit is ${concurrency.limit} active projects. ${concurrency.activePipelines} currently have generation work in progress. This is an app concurrency limit, not an image-credit limit.`,
    }, { status: 429 });
  }

  const characters = await prisma.character.findMany({
    where: {
      projectId,
      ...(parsed.data.ids ? { id: { in: parsed.data.ids } } : {}),
    },
    orderBy: { order: "asc" },
  });

  const queue = getCharacterImageQueue();
  const force = parsed.data.force === true;

  const jobs = await Promise.all(
    characters.map(async (character) => {
      let retryFailedJob = false;
      if (!force) {
        const idempotencyKey = createHash("sha256").update(`CHARACTER_IMAGE:${character.id}`).digest("hex");

        const existing = await prisma.job.findUnique({ where: { idempotencyKey } });
        if (existing && existing.status !== "FAILED" && existing.status !== "CANCELLED") {
          return existing;
        }

        retryFailedJob = existing !== null;

        if (!retryFailedJob) {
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
        }
      }

      const idempotencyKey = createHash("sha256")
        .update(`CHARACTER_IMAGE:${character.id}:${randomUUID()}`)
        .digest("hex");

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

      await queue.add("character-image-job", {
        jobId,
        projectId,
        characterId: character.id,
        forceRegenerate: force || retryFailedJob,
      });

      return job;
    }),
  );

  return NextResponse.json({ jobs }, { status: 202 });
}
