import { randomUUID } from "node:crypto";
import { z } from "zod";
import { S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import { ProviderError, edlSchema, renderEdl } from "@storyreel/core";
import type { EdlSubtitleCue, EdlVideoClip, RenderOptions } from "@storyreel/core";
import { safeAppendJobEvent, updateJobStatus } from "../lib/jobEvents";
import { logger } from "../lib/logger";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, fetchAssetBytes, putObject } from "../lib/s3";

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

/**
 * Rebuilds one subtitle cue per scene for an older EDL saved with an empty
 * subtitle track. Video entries are folded into per-scene windows by `group`:
 * a v4 EDL emits one entry per sub-clip, contiguous and sharing
 * `group: "scene-<index>"`; a v3 EDL has no `group`, so each entry is its own
 * window (1:1 with scenes, by order).
 *
 * A scene claims the window whose `group` is its own `scene-<index>`, so a
 * scene that assembly skipped (no group in `video`) gets no cue and cannot
 * shift later scenes. Scenes with no grouped window are paired by order with
 * the ungrouped windows -- for a v3 EDL that is today's positional pairing.
 */
export function rebuildSubtitlesFromScenes(
  video: EdlVideoClip[],
  scenes: { index: number; voiceover: string | null }[],
): EdlSubtitleCue[] {
  const windows: { group: string | undefined; start: number; totalDurationSec: number }[] = [];
  let previousGroup: string | undefined;
  for (const [i, entry] of video.entries()) {
    if (i === 0 || entry.group === undefined || entry.group !== previousGroup) {
      windows.push({ group: entry.group, start: entry.start, totalDurationSec: 0 });
    }
    previousGroup = entry.group;
    windows[windows.length - 1]!.totalDurationSec += (entry.out - entry.in) / entry.speed + (entry.freezeTailSec ?? 0);
  }
  const ungrouped = windows.filter((w) => w.group === undefined);
  let nextUngrouped = 0;
  return scenes.flatMap((scene) => {
    const window =
      windows.find((w) => w.group === `scene-${scene.index}`) ?? ungrouped[nextUngrouped++];
    if (!window || !scene.voiceover?.trim()) return [];
    return [
      {
        id: `s-scene-${scene.index}`,
        start: window.start,
        end: window.start + window.totalDurationSec,
        text: scene.voiceover,
        style: "default",
      },
    ];
  });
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
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const edl = edlSchema.parse(project.edl);
    // Older saved EDLs could have an empty subtitle track because caption
    // creation depended on a separate SUBTITLE asset. Rebuild captions from
    // the persisted scene narration so previously created projects export too.
    if (edl.tracks.subtitle.length === 0) {
      const scenes = await prisma.scene.findMany({ where: { projectId }, orderBy: { index: "asc" } });
      edl.tracks.subtitle = rebuildSubtitlesFromScenes(edl.tracks.video, scenes);
    }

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
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
    await publisher.publishJobProgress({ projectId, type: "RENDER", status: "SUCCEEDED", assetId: renderAsset.id });

    return { assetId: renderAsset.id };
  } catch (err) {
    const errorCode = err instanceof ProviderError ? err.code : "UNKNOWN";
    const errorMessage = err instanceof Error ? err.message : String(err);

    await safeAppendJobEvent(prisma, { jobId, level: "error", message: "FAILED", data: { errorCode, errorMessage } });
    await safeAppendJobEvent(prisma, { jobId, level: "error", message: "RENDER_FAILED", data: { errorCode, errorMessage } });
    await updateJobStatus(prisma, { jobId, status: "FAILED", errorCode, errorMessage });

    try {
      await publisher.publishJobProgress({ projectId, type: "RENDER", status: "FAILED" });
    } catch (publishErr) {
      logger.error({ jobId, projectId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
