import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@storyreel/db";
import { logger } from "./logger";

/**
 * Thin Prisma-backed helper to append a JobEvent row (schema.prisma
 * `model JobEvent { id; jobId; at; level; message; data }`).
 */
export async function appendJobEvent(
  prisma: PrismaClient,
  params: { jobId: string; level: string; message: string; data?: unknown },
): Promise<void> {
  await prisma.jobEvent.create({
    data: {
      id: randomUUID(),
      jobId: params.jobId,
      level: params.level,
      message: params.message,
      data: params.data === undefined ? undefined : (params.data as object),
    },
  });
}

/**
 * Appends a JobEvent, but never lets a write failure (DB down, constraint
 * error) escape and mask whatever error the caller is already handling --
 * logs and swallows instead. Was duplicated verbatim across 5 processors
 * (storyPlan, characterImage, sceneImage, sceneScript, ttsFitCheck);
 * centralized here since all 5 already import `appendJobEvent` from this
 * module.
 */
export async function safeAppendJobEvent(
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
 * Updates the `Job` row's own `status` (+ `startedAt`/`finishedAt`/
 * `errorCode`/`errorMessage`) column -- distinct from, and previously never
 * written alongside, `safeAppendJobEvent`'s `JobEvent` audit-trail row and
 * `RedisPublisher.publishJobProgress`'s ephemeral SSE message. Without this,
 * `Job.status` stayed `"QUEUED"` forever (set once at job creation in every
 * `POST` route, never updated again), which made `checkConcurrentPipelines`
 * (apps/web/src/lib/rateLimit.ts, counts `Job` rows with
 * `status IN ("QUEUED", "RUNNING")`) treat every job any user ever created as
 * permanently in-flight.
 *
 * Same non-throwing discipline as `safeAppendJobEvent`: a write failure here
 * must never mask whatever error the caller is already handling, or crash an
 * otherwise-successful job -- logs and swallows instead.
 */
export async function updateJobStatus(
  prisma: PrismaClient,
  params: {
    jobId: string;
    status: "RUNNING" | "SUCCEEDED" | "FAILED";
    errorCode?: string | null;
    errorMessage?: string | null;
    /** Which provider actually produced this job's result (e.g. "gemini",
     * "openai:cred-id", "cloudflare:cred-id") -- the schema's own
     * `Job.provider`/`credentialId` columns existed from the start but were
     * never written anywhere; set on SUCCEEDED so the UI can label each
     * asset with the real model/engine that generated it, not an assumed
     * one. `credentialId` is only meaningful for DB-credential-backed
     * providers (openai/cloudflare/hf_space/azure_tts); free/credentialless
     * ones (gemini via env key, edge_tts, myanmar_tts) leave it null. */
    provider?: string | null;
    credentialId?: string | null;
  },
): Promise<void> {
  try {
    const data: {
      status: typeof params.status;
      startedAt?: Date;
      finishedAt?: Date;
      errorCode?: string | null;
      errorMessage?: string | null;
      provider?: string | null;
      credentialId?: string | null;
    } = {
      status: params.status,
    };
    if (params.status === "RUNNING") {
      data.startedAt = new Date();
    } else {
      data.finishedAt = new Date();
    }
    if (params.status === "FAILED") {
      data.errorCode = params.errorCode ?? null;
      data.errorMessage = params.errorMessage ?? null;
    }
    if (params.status === "SUCCEEDED" && params.provider !== undefined) {
      data.provider = params.provider;
      data.credentialId = params.credentialId ?? null;
    }
    await prisma.job.update({ where: { id: params.jobId }, data });
  } catch (writeErr) {
    logger.error({ jobId: params.jobId, status: params.status, err: writeErr }, "Job.status update failed");
  }
}
