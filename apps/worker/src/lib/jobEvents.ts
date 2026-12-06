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
