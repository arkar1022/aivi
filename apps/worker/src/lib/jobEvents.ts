import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@storyreel/db";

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
