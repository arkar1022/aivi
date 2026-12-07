import { randomUUID } from "node:crypto";
import { z } from "zod";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import { edlSchema, renderEdl } from "@storyreel/core";
import type { RenderOptions } from "@storyreel/core";
import { safeAppendJobEvent } from "../lib/jobEvents";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";

/** Real RENDER payload (ARCHITECTURE.md §11 "enqueue RENDER"). */
export const renderPayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  options: z
    .object({
      resolution: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
      burnSubtitles: z.boolean().optional(),
      includeMusic: z.boolean().optional(),
    })
    .optional(),
});
export type RenderPayload = z.infer<typeof renderPayloadSchema>;

export interface RenderDeps {
  prisma: PrismaClient;
  publisher: RedisPublisher;
  /** Injectable for tests; defaults to `createS3Client()` (points at MinIO locally). */
  s3?: S3Client;
}

export interface ProcessRenderResult {
  assetId: string;
}

async function streamToBuffer(body: unknown): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer | Uint8Array>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function fetchAssetBytes(client: S3Client, storageKey: string): Promise<Buffer> {
  const res = await client.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: storageKey }));
  return streamToBuffer(res.Body);
}

/**
 * Processes one `render` queue RENDER job (ARCHITECTURE.md §11 `POST
 * /export {type: "mp4"}`): loads `Project.edl` (parsed through `edlSchema`
 * -- it's untyped `Json` on the Prisma row), collects every `assetId` the
 * EDL's video/voice/music tracks reference, loads the matching `Asset` rows
 * in one query, and renders via `renderEdl` with a `resolveAsset` callback
 * that looks up each asset's `storageKey` from those loaded rows and fetches
 * its bytes from S3 (same `GetObjectCommand`+`streamToBuffer` shape as
 * `videoClip.ts`). Uploads the resulting MP4 to a new storage key, creates
 * `Asset(kind="RENDER")`, and appends a `"RENDER_READY"` JobEvent on success
 * -- this milestone's only "notify" mechanism (no email infra exists yet;
 * the SSE/JobEvent channel every client already polls/subscribes to IS the
 * notification). On failure, appends `"RENDER_FAILED"` and re-throws (never
 * swallowed -- BullMQ's own retry/failure handling takes it from there, same
 * as every other processor).
 */
export async function processRender(payload: RenderPayload, deps: RenderDeps): Promise<ProcessRenderResult> {
  const { jobId, projectId, options } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });

  try {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const edl = edlSchema.parse(project.edl);

    const assetIds = new Set<string>();
    for (const clip of edl.tracks.video) assetIds.add(clip.assetId);
    for (const clip of edl.tracks.voice) assetIds.add(clip.assetId);
    for (const clip of edl.tracks.music) assetIds.add(clip.assetId);

    const assets = await prisma.asset.findMany({ where: { id: { in: Array.from(assetIds) } } });
    const storageKeyByAssetId = new Map(assets.map((a) => [a.id, a.storageKey]));

    async function resolveAsset(assetId: string): Promise<Buffer> {
      const storageKey = storageKeyByAssetId.get(assetId);
      if (!storageKey) throw new Error(`RENDER: no Asset row found for EDL assetId ${assetId}`);
      return fetchAssetBytes(s3, storageKey);
    }

    const renderOptions: RenderOptions | undefined = options;
    const videoBuffer = await renderEdl(edl, resolveAsset, renderOptions);

    const renderStorageKey = `projects/${projectId}/renders/${randomUUID()}.mp4`;
    await putObject(renderStorageKey, videoBuffer, "video/mp4", { client: s3 });

    const renderAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId: null,
        kind: "RENDER",
        source: "GENERATED",
        storageKey: renderStorageKey,
        mime: "video/mp4",
        inputHash: jobId,
        params: { options: options ?? {} } as object,
        version: 1,
      },
    });

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "info",
      message: "SUCCEEDED",
      data: { assetId: renderAsset.id },
    });
    await safeAppendJobEvent(prisma, {
      jobId,
      level: "info",
      message: "RENDER_READY",
      data: { assetId: renderAsset.id },
    });
    await publisher.publishJobProgress({ projectId, type: "RENDER", status: "SUCCEEDED", assetId: renderAsset.id });

    return { assetId: renderAsset.id };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);

    await safeAppendJobEvent(prisma, { jobId, level: "error", message: "FAILED", data: { errorMessage } });
    await safeAppendJobEvent(prisma, { jobId, level: "error", message: "RENDER_FAILED", data: { errorMessage } });

    try {
      await publisher.publishJobProgress({ projectId, type: "RENDER", status: "FAILED" });
    } catch (publishErr) {
      console.error(`FAILED progress publish failed (job ${jobId})`, publishErr);
    }

    throw err;
  }
}
