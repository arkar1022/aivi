import { z } from "zod";
import type { PrismaClient } from "@storyreel/db";
import type { LLMProvider, ProviderContext } from "@storyreel/core";
import { ProviderError } from "@storyreel/core";
import { appendJobEvent } from "../lib/jobEvents";
import { RedisPublisher } from "../lib/redisPubSub";

/**
 * Placeholder STORY_PLAN payload the `story` queue processes end to end
 * for M1 (ARCHITECTURE.md §4.1 defines the real, much larger shape —
 * schema validation/repair for the full contract lands with the actual
 * STORY_PLAN task). Here we only prove the worker skeleton: write a
 * JobEvent per state transition, call the LLMProvider, publish progress.
 */
export const mockStoryPlanPayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
});
export type MockStoryPlanPayload = z.infer<typeof mockStoryPlanPayloadSchema>;

const placeholderResultSchema = z.object({
  title: z.string(),
});

function placeholderContext(): ProviderContext {
  return {
    credential: {
      id: "mock-credential",
      provider: "mock",
      label: "mock",
      enabled: true,
      status: "HEALTHY",
      cooldownUntil: null,
      quotaResetAt: null,
      maxConcurrency: 1,
      inFlight: 0,
      dailyLimit: null,
      usedToday: 0,
      priority: 100,
      lastError: null,
      lastCheckedAt: null,
      meta: null,
      secret: "mock-secret",
    },
    signal: new AbortController().signal,
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  };
}

export interface MockStoryPlanDeps {
  prisma: PrismaClient;
  llm: LLMProvider;
  publisher: RedisPublisher;
}

/**
 * Appends a JobEvent, but never lets a write failure (DB down, constraint
 * error) escape and mask whatever error the caller is already handling —
 * logs and swallows instead (console.error is fine for M1; see Task 4
 * fix-worker review round 2).
 */
async function safeAppendJobEvent(
  prisma: PrismaClient,
  params: { jobId: string; level: string; message: string; data?: unknown },
): Promise<void> {
  try {
    await appendJobEvent(prisma, params);
  } catch (writeErr) {
    console.error(`JobEvent write failed (job ${params.jobId}, message ${params.message})`, writeErr);
  }
}

/**
 * Processes one `story` queue job: RUNNING JobEvent -> LLMProvider.json ->
 * SUCCEEDED JobEvent + pub/sub progress, or FAILED JobEvent + pub/sub
 * progress on ANY thrown error (ProviderError's own `code`, else
 * "UNKNOWN"), always rethrown so BullMQ records the job as failed with the
 * original error — a FAILED-path write/publish failure is logged and
 * swallowed rather than replacing that original error.
 */
export async function processMockStoryPlan(
  payload: MockStoryPlanPayload,
  deps: MockStoryPlanDeps,
): Promise<{ title: string }> {
  const { jobId, projectId } = payload;
  const { prisma, llm, publisher } = deps;

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });

  try {
    const result = await llm.json<{ title: string }>(
      {
        system: "Return a placeholder story title.",
        input: [],
        schemaName: "MockStoryPlan",
        schema: { type: "object", properties: { title: { type: "string" } } },
        zod: placeholderResultSchema,
      },
      placeholderContext(),
    );

    await safeAppendJobEvent(prisma, { jobId, level: "info", message: "SUCCEEDED" });
    await publisher.publishJobProgress({ projectId, type: "STORY_PLAN", status: "SUCCEEDED" });

    return result;
  } catch (err) {
    const errorCode = err instanceof ProviderError ? err.code : "UNKNOWN";

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "error",
      message: "FAILED",
      data: { errorCode },
    });

    try {
      await publisher.publishJobProgress({ projectId, type: "STORY_PLAN", status: "FAILED" });
    } catch (publishErr) {
      console.error(`FAILED progress publish failed (job ${jobId})`, publishErr);
    }

    throw err;
  }
}
