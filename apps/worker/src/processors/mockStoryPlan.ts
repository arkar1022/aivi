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
 * Processes one `story` queue job: RUNNING JobEvent -> LLMProvider.json ->
 * SUCCEEDED JobEvent + pub/sub progress, or FAILED JobEvent on a thrown
 * ProviderError (rethrown so BullMQ records the job as failed).
 */
export async function processMockStoryPlan(
  payload: MockStoryPlanPayload,
  deps: MockStoryPlanDeps,
): Promise<{ title: string }> {
  const { jobId, projectId } = payload;
  const { prisma, llm, publisher } = deps;

  await appendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });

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

    await appendJobEvent(prisma, { jobId, level: "info", message: "SUCCEEDED" });
    await publisher.publishJobProgress({ projectId, type: "STORY_PLAN", status: "SUCCEEDED" });

    return result;
  } catch (err) {
    if (err instanceof ProviderError) {
      await appendJobEvent(prisma, {
        jobId,
        level: "error",
        message: "FAILED",
        data: { errorCode: err.code },
      });
      await publisher.publishJobProgress({ projectId, type: "STORY_PLAN", status: "FAILED" });
    }
    throw err;
  }
}
