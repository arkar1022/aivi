import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import type { ProviderContext } from "@storyreel/core";
import { ProviderError, VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER, renderKenBurns, probeVideo } from "@storyreel/core";
// Deep subpath import, not the package root -- same precedent as
// sceneImage.ts's own `runWithProviders` import (not yet re-exported from
// `@storyreel/core`'s package root; adding that export is outside this
// task's Files allowed).
import { runWithProviders } from "@storyreel/core/src/pipeline/runWithProviders";
import { safeAppendJobEvent, updateJobStatus } from "../lib/jobEvents";
import { logger } from "../lib/logger";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, fetchAssetBytes, putObject } from "../lib/s3";
import { parseProviderId, recordUsage } from "../lib/usageLedger";
import { getVideoProviders } from "../providers/videoProviders";

/** Real VIDEO_CLIP payload (ARCHITECTURE.md §4.5 / §11 "enqueue VIDEO_CLIP"). */
export const videoClipPayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  sceneId: z.string(),
  /** Set by `scenes/run/route.ts` when `force: true` -- skips the inputHash dedupe check below so a retry always produces a new clip. */
  forceRegenerate: z.boolean().optional(),
});
export type VideoClipPayload = z.infer<typeof videoClipPayloadSchema>;

export interface VideoClipDeps {
  prisma: PrismaClient;
  publisher: RedisPublisher;
  /** Injectable for tests; defaults to `createS3Client()` (points at MinIO locally). */
  s3?: S3Client;
  /**
   * Test-only seam passed straight into `runWithProviders`'s own `sleep`
   * override: production never sets this (real backoff sleeps apply), but
   * video's backoff base is 20s (§8.2) -- a test that forces every provider
   * to exhaust its `maxAttempts` would otherwise really wait tens of seconds
   * per attempt. Never used outside `videoClip.test.ts`.
   */
  sleep?: (ms: number) => Promise<void>;
}

export interface ProcessVideoClipResult {
  assetId?: string;
  deduped: boolean;
  /** Undefined when the scene has no scene-image at all yet (skipped, not failed). */
  skipped: boolean;
  source?: "GENERATED" | "FALLBACK";
}

/**
 * AGENT_PROMPTS.md §8's camera-phrase map. `static`/`slow_push_in`/`pan_left`
 * are transcribed verbatim from §8's own three examples; the remaining
 * `cameraMoveSchema` values (packages/core/src/schemas/sceneBatch.ts) have no
 * spec-given phrase (§8 says "etc.") -- filled in analogously to the given
 * three, same "slow, subtle, natural" register.
 * Assuming: the analogous phrases below for pan_right/slow_pull_out/tilt_up/
 * tilt_down/orbit_slight (not given verbatim by §8). Risk: a reviewer may
 * want the exact wording tuned. Verify by: a later task reading real
 * provider output quality for these camera moves.
 */
const CAMERA_PHRASE_MAP: Record<string, string> = {
  static: "locked-off static camera",
  slow_push_in: "slow gentle push-in",
  slow_pull_out: "slow gentle pull-out",
  pan_left: "slow pan to the left",
  pan_right: "slow pan to the right",
  tilt_up: "slow tilt upward",
  tilt_down: "slow tilt downward",
  orbit_slight: "slight orbital camera move",
};

/** `camera` is nullable (Scene.camera) / may be an unrecognized value -- defaults to the static phrase, same register as the map's own entries. */
function cameraPhrase(camera: string | null | undefined): string {
  if (!camera) return CAMERA_PHRASE_MAP.static!;
  return CAMERA_PHRASE_MAP[camera] ?? CAMERA_PHRASE_MAP.static!;
}

/**
 * AGENT_PROMPTS.md §8's default negative prompt, transcribed verbatim (the
 * source wraps it across two lines for Markdown only; folded to one string
 * here with no wording change).
 */
export const DEFAULT_NEGATIVE_PROMPT =
  "fast motion, sudden movement, morphing, distorted face, extra limbs, extra fingers, " +
  "deformed hands, flickering, jitter, blurry, low quality, watermark, text, subtitles, " +
  "scene change, new characters appearing, duplicate characters, overexposed, static frozen frame";

/**
 * AGENT_PROMPTS.md §8's motion-prompt template, transcribed verbatim.
 * `styleShort` is `Project.style` (the short style field, e.g. "2D
 * cartoon") -- distinct from `sceneImage.ts`'s `styleBlock` (the long
 * `story.style_block` paragraph), since §8 names it "style_short".
 */
function buildMotionPrompt(motionPrompt: string, camera: string | null | undefined, styleShort: string): string {
  return `${motionPrompt} Camera: ${cameraPhrase(camera)}. Smooth, subtle, natural motion, consistent character appearance, ${styleShort} animation.`;
}

/** §8's documented default `steps` (4, "Lightning" build). */
const DEFAULT_STEPS = 4;

/** §14's "Clip has wrong duration ... → OUTPUT_INVALID" tolerance band around `scene.durationSec`. */
const DURATION_TOLERANCE_SEC = 1.0;

/** Codes `runWithProviders` surfaces only once its own fallback ladder is fully exhausted across every provider (not a single provider's transient error) -- §8.3's documented trigger for the Ken Burns last resort. */
const LADDER_EXHAUSTED_CODES = new Set([
  "PROVIDER_UNAVAILABLE",
  "QUOTA_EXHAUSTED",
  "AUTH_INVALID",
  "CONTRACT_CHANGED",
]);

function providerContext(): ProviderContext {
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

function isDurationValid(probedSec: number, expectedSec: number): boolean {
  return Math.abs(probedSec - expectedSec) <= DURATION_TOLERANCE_SEC;
}

/**
 * Processes one `video` queue VIDEO_CLIP job: loads the `Scene`
 * (motionPrompt, camera, durationSec, selectedImageId) + `Project` (layout,
 * style), resolves the scene's processed image (falling back to the raw
 * SCENE_IMAGE if no SCENE_IMAGE_PROCESSED sibling exists yet) -- a scene
 * with no scene-image at all is skipped (not failed) with a
 * `"SCENE_IMAGE_NOT_READY"` warning, same skip-not-fail shape as
 * `sceneImage.ts`'s `CHARACTER_NOT_LOCKED`. Builds the §8 motion prompt +
 * negative prompt, computes `inputHash` from motionPrompt+negativePrompt+
 * durationSec+selectedImageId, dedupe-checks `Asset(kind=CLIP, sceneId,
 * inputHash)` first (skipped when `forceRegenerate`); else `runWithProviders`
 * against `getVideoProviders`, falling back to `renderKenBurns` once the
 * provider ladder is fully exhausted (§8.3's last resort, not a job
 * failure). Probes the result with `probeVideo`; a 0-byte/corrupt or
 * grossly-wrong-duration result is retried once (one more full
 * generate-or-Ken-Burns attempt), then fails as `OUTPUT_INVALID`. Uploads
 * `Asset(kind=CLIP)` (`source="GENERATED"` for a real provider, `"FALLBACK"`
 * for Ken Burns), sets `Scene.clipStatus="SUCCEEDED"`, auto-selects
 * `selectedClipId` if unset.
 */
export async function processVideoClip(
  payload: VideoClipPayload,
  deps: VideoClipDeps,
): Promise<ProcessVideoClipResult> {
  const { jobId, projectId, sceneId, forceRegenerate } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    if (!scene.selectedImageId) {
      await safeAppendJobEvent(prisma, { jobId, level: "warn", message: "SCENE_IMAGE_NOT_READY" });
      await prisma.scene.update({ where: { id: sceneId }, data: { clipStatus: "PENDING" } });
      // Same completion-shaped skip as sceneImage.ts's CHARACTER_NOT_LOCKED
      // path -- without this, Job.status would stay "RUNNING" forever.
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SKIPPED", sceneId });
      return { deduped: false, skipped: true };
    }

    const selectedAsset = await prisma.asset.findUnique({ where: { id: scene.selectedImageId } });
    if (!selectedAsset) {
      await safeAppendJobEvent(prisma, { jobId, level: "warn", message: "SCENE_IMAGE_NOT_READY" });
      await prisma.scene.update({ where: { id: sceneId }, data: { clipStatus: "PENDING" } });
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SKIPPED", sceneId });
      return { deduped: false, skipped: true };
    }

    let imageAsset = selectedAsset;
    if (selectedAsset.kind !== "SCENE_IMAGE_PROCESSED") {
      const processed = await prisma.asset.findFirst({
        where: { sceneId, kind: "SCENE_IMAGE_PROCESSED", inputHash: selectedAsset.inputHash },
        orderBy: { version: "desc" },
      });
      if (processed) imageAsset = processed;
    }

    const styleShort = project.style;
    const prompt = buildMotionPrompt(scene.motionPrompt, scene.camera, styleShort);
    const negativePrompt = DEFAULT_NEGATIVE_PROMPT;

    // Assuming: hash inputs are exactly motionPrompt+negativePrompt+
    // durationSec+selectedImageId per the brief's Change line (the raw
    // `scene.motionPrompt` field, not the fully composed `prompt` above
    // with camera/style folded in) -- same sha256-join-"|" convention as
    // sceneImage.ts/ttsFitCheck.ts. Risk: a camera-only edit won't bust this
    // cache. Verify by: a later task deciding whether camera/style should
    // fold into the dedupe key too.
    const inputHash = createHash("sha256")
      .update([scene.motionPrompt, negativePrompt, String(scene.durationSec), scene.selectedImageId].join("|"))
      .digest("hex");

    const existingAsset = forceRegenerate
      ? null
      : await prisma.asset.findFirst({
          where: { sceneId, kind: "CLIP", inputHash },
          orderBy: { version: "desc" },
        });

    if (existingAsset) {
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "info",
        message: "SUCCEEDED",
        data: { deduped: true, assetId: existingAsset.id },
      });
      await prisma.scene.update({
        where: { id: sceneId },
        data: {
          clipStatus: "SUCCEEDED",
          selectedClipId: scene.selectedClipId ?? existingAsset.id,
        },
      });
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SUCCEEDED", sceneId });
      return { assetId: existingAsset.id, deduped: true, skipped: false, source: existingAsset.source as "GENERATED" | "FALLBACK" };
    }

    const imageBytes = await fetchAssetBytes(s3, imageAsset.storageKey);
    const kenBurnsSize = VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].hfSpace480p;
    const width = imageAsset.width ?? kenBurnsSize.w;
    const height = imageAsset.height ?? kenBurnsSize.h;

    const providers = await getVideoProviders(prisma);

    interface Attempt {
      video: Buffer;
      source: "GENERATED" | "FALLBACK";
      seed?: number;
      meta: Record<string, unknown>;
      costUsd?: number;
      /** `parseProviderId`'s input: the wrapped-credential provider id for a real generate(), or `"ken_burns"` for the local fallback (no `ProviderCredential` row). */
      providerId: string;
    }

    async function attemptGenerate(): Promise<Attempt> {
      try {
        let usedProviderId = "unknown";
        const result = await runWithProviders({
          jobKind: "video",
          providers,
          sleep: deps.sleep,
          call: (provider) => {
            usedProviderId = provider.id;
            return provider.generate(
              { image: imageBytes, prompt, negativePrompt, durationSec: scene.durationSec, steps: DEFAULT_STEPS },
              providerContext(),
            );
          },
        });
        return {
          video: result.video,
          source: "GENERATED",
          seed: result.seed,
          meta: result.meta,
          costUsd: result.costUsd,
          providerId: usedProviderId,
        };
      } catch (err) {
        if (err instanceof ProviderError && LADDER_EXHAUSTED_CODES.has(err.code)) {
          await safeAppendJobEvent(prisma, {
            jobId,
            level: "warn",
            message: "VIDEO_PROVIDERS_EXHAUSTED",
            data: { errorCode: err.code },
          });
          const video = await renderKenBurns(imageBytes, { durationSec: scene.durationSec, width, height });
          return { video, source: "FALLBACK", meta: {}, providerId: "ken_burns" };
        }
        throw err;
      }
    }

    async function probeOrInvalid(video: Buffer) {
      const probe = await probeVideo(video);
      if (!isDurationValid(probe.durationSec, scene.durationSec)) {
        throw new ProviderError(
          "OUTPUT_INVALID",
          `clip duration ${probe.durationSec}s does not match scene duration ${scene.durationSec}s`,
        );
      }
      return probe;
    }

    let attempt = await attemptGenerate();
    let probe;
    try {
      probe = await probeOrInvalid(attempt.video);
    } catch (err) {
      if (!(err instanceof ProviderError) || err.code !== "OUTPUT_INVALID") throw err;
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "warn",
        message: "OUTPUT_INVALID",
        data: { errorMessage: err.message },
      });
      // One repair retry only (§8.2/§14), no third attempt: a second
      // OUTPUT_INVALID here propagates uncaught to the outer catch below.
      attempt = await attemptGenerate();
      probe = await probeOrInvalid(attempt.video);
    }

    const videoStorageKey = `projects/${projectId}/scenes/${sceneId}/${inputHash}.mp4`;
    await putObject(videoStorageKey, attempt.video, "video/mp4", { client: s3 });

    const lastAsset = await prisma.asset.findFirst({
      where: { sceneId, kind: "CLIP" },
      orderBy: { version: "desc" },
    });
    const version = (lastAsset?.version ?? 0) + 1;

    const clipAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId,
        kind: "CLIP",
        source: attempt.source,
        storageKey: videoStorageKey,
        mime: "video/mp4",
        width: probe.width,
        height: probe.height,
        durationSec: probe.durationSec,
        inputHash,
        params: {
          prompt,
          negativePrompt,
          durationSec: scene.durationSec,
          seed: attempt.seed ?? null,
          meta: attempt.meta,
        } as object,
        costUsd: attempt.costUsd ?? null,
        version,
      },
    });

    const { provider: usedProvider, credentialId: usedCredentialId } = parseProviderId(attempt.providerId);
    await recordUsage(prisma, {
      projectId,
      credentialId: usedCredentialId,
      provider: usedProvider,
      unitType: "clip",
      units: 1,
      costUsd: attempt.costUsd ?? null,
    });

    await prisma.scene.update({
      where: { id: sceneId },
      data: {
        clipStatus: "SUCCEEDED",
        selectedClipId: scene.selectedClipId ?? clipAsset.id,
      },
    });

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "info",
      message: "SUCCEEDED",
      data: { assetId: clipAsset.id, source: attempt.source },
    });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
    await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SUCCEEDED", sceneId });

    return { assetId: clipAsset.id, deduped: false, skipped: false, source: attempt.source };
  } catch (err) {
    const errorCode = err instanceof ProviderError ? err.code : "UNKNOWN";
    const errorMessage = err instanceof Error ? err.message : String(err);

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "error",
      message: "FAILED",
      data: { errorCode },
    });
    await updateJobStatus(prisma, { jobId, status: "FAILED", errorCode, errorMessage });

    try {
      await prisma.scene.update({ where: { id: sceneId }, data: { clipStatus: "FAILED" } });
    } catch (updateErr) {
      logger.error({ jobId, projectId, sceneId, err: updateErr }, "Scene.clipStatus FAILED update failed");
    }

    try {
      await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "FAILED", sceneId });
    } catch (publishErr) {
      logger.error({ jobId, projectId, sceneId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
