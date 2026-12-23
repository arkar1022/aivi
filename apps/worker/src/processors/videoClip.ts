import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import type { CameraMove, ProviderContext } from "@storyreel/core";
import { PROVIDER_CLIP_MAX_SEC, ProviderError, VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER, IMAGE_ASPECT_RATIO_BY_LAYOUT, renderKenBurns, probeVideo } from "@storyreel/core";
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

/** AGENT_PROMPTS.md §7.2's joint reference-image cap, same value sceneImage.ts's own ref-gathering already uses. */
const MAX_REFS = 14;

interface RefImage {
  label: string;
  mime: string;
  data: Buffer;
  kind?: "character" | "object";
}

/**
 * Builds the project's locked character/object reference images for a
 * `MUSE_DIRECT` sub-clip (spec Desired behavior §2: "the project's locked
 * character/object reference images"), reusing the same joint-14-cap,
 * characters-first, lock-check shape sceneImage.ts's own ref-gathering
 * already uses for `SCENE_IMAGE` calls (not imported from there -- that
 * processor exports no reusable helper for this and is outside this task's
 * Files allowed; re-implemented here against the same `Character`/
 * `StoryObject`/`Asset` rows). Returns `unlockedCharacterSlugs`/
 * `unlockedObjectSlugs` instead of refs when a referenced character/object
 * isn't locked yet, so the caller can skip the job the same way the
 * existing missing-image branches below do, rather than failing hard.
 */
async function gatherLockedRefs(
  prisma: PrismaClient,
  s3: S3Client,
  scene: { projectId: string; characterSlugs: string[]; objectSlugs: string[] },
): Promise<{ refs: RefImage[]; lockedAssetIds: string[]; unlockedCharacterSlugs: string[]; unlockedObjectSlugs: string[] }> {
  const { projectId } = scene;

  const allCharacters =
    scene.characterSlugs.length > 0
      ? await prisma.character.findMany({ where: { projectId, slug: { in: scene.characterSlugs } } })
      : [];
  const charactersBySlug = new Map(allCharacters.map((c) => [c.slug, c]));
  const orderedCharacters = scene.characterSlugs
    .map((slug) => charactersBySlug.get(slug))
    .filter((c): c is NonNullable<typeof c> => c !== undefined)
    .slice(0, MAX_REFS);

  const unlockedCharacterSlugs = orderedCharacters.filter((c) => !c.lockedAssetId).map((c) => c.slug);
  if (unlockedCharacterSlugs.length > 0) {
    return { refs: [], lockedAssetIds: [], unlockedCharacterSlugs, unlockedObjectSlugs: [] };
  }

  const allObjects =
    scene.objectSlugs.length > 0
      ? await prisma.storyObject.findMany({ where: { projectId, slug: { in: scene.objectSlugs } } })
      : [];
  const objectsBySlug = new Map(allObjects.map((o) => [o.slug, o]));
  const orderedObjects = scene.objectSlugs
    .map((slug) => objectsBySlug.get(slug))
    .filter((o): o is NonNullable<typeof o> => o !== undefined);
  const inCapObjects = orderedObjects.slice(0, MAX_REFS - orderedCharacters.length);

  const unlockedObjectSlugs = inCapObjects.filter((o) => !o.lockedAssetId).map((o) => o.slug);
  if (unlockedObjectSlugs.length > 0) {
    return { refs: [], lockedAssetIds: [], unlockedCharacterSlugs: [], unlockedObjectSlugs };
  }

  const characterLockedAssetIds = orderedCharacters.map((c) => c.lockedAssetId as string);
  const objectLockedAssetIds = inCapObjects.map((o) => o.lockedAssetId as string);
  const lockedAssetIds = [...characterLockedAssetIds, ...objectLockedAssetIds];

  const lockedAssets = await prisma.asset.findMany({ where: { id: { in: lockedAssetIds } } });
  const assetsById = new Map(lockedAssets.map((a) => [a.id, a]));

  const characterRefs = await Promise.all(
    orderedCharacters.map(async (character) => {
      const asset = assetsById.get(character.lockedAssetId as string);
      if (!asset) throw new Error(`Character ${character.id}'s lockedAssetId ${character.lockedAssetId} has no Asset row`);
      return { label: character.nameEn ?? character.name, mime: "image/png", data: await fetchAssetBytes(s3, asset.storageKey) };
    }),
  );
  const objectRefs = await Promise.all(
    inCapObjects.map(async (object) => {
      const asset = assetsById.get(object.lockedAssetId as string);
      if (!asset) throw new Error(`Object ${object.id}'s lockedAssetId ${object.lockedAssetId} has no Asset row`);
      return { label: object.nameEn, mime: "image/png", data: await fetchAssetBytes(s3, asset.storageKey), kind: "object" as const };
    }),
  );

  // Characters always come first (joint 14-reference cap, same convention sceneImage.ts uses).
  return { refs: [...characterRefs, ...objectRefs], lockedAssetIds, unlockedCharacterSlugs: [], unlockedObjectSlugs: [] };
}

/** Real VIDEO_CLIP payload (ARCHITECTURE.md §4.5 / §11 "enqueue VIDEO_CLIP"). */
export const videoClipPayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  sceneId: z.string(),
  subClipId: z.string(),
  /** Set by `scenes/run/route.ts` when `force: true` -- skips the inputHash dedupe check below so a retry always produces a new clip. */
  forceRegenerate: z.boolean().optional(),
  /** Internal one-time retry scheduled after an account's ZeroGPU allowance resets. */
  quotaRetryAttempt: z.number().int().nonnegative().optional(),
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
  /** True when this sub-clip's selected image is not ready. */
  skipped: boolean;
  source?: "GENERATED" | "FALLBACK";
  /** Set only when every HF account is quota-blocked and an exact reset is available. */
  retryAt?: Date;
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
 *
 * §8's template ends `${style_short} animation`, written when every
 * project was an animated story. Adapt-a-Story's REALISTIC mode seeds
 * `styleShort` with a live-action/photographic description (styleModes.ts),
 * so hardcoding "animation" after it told the video provider to animate a
 * style block that explicitly asked for the opposite. `styleNoun` lets the
 * caller supply the right closing word per `Project.styleMode` instead.
 */
function buildMotionPrompt(motionPrompt: string, camera: string | null | undefined, styleShort: string, styleNoun: string): string {
  return `${motionPrompt} Camera: ${cameraPhrase(camera)}. Smooth, subtle, natural motion, consistent character appearance, ${styleShort} ${styleNoun}.`;
}

/** §8's documented default `steps` (4, "Lightning" build). */
const DEFAULT_STEPS = 4;

/** §14's "Clip has wrong duration ... → OUTPUT_INVALID" tolerance band around sub-clip duration. */
const DURATION_TOLERANCE_SEC = 1.0;
const CREDENTIAL_POOL_WAIT_MS = 10 * 60_000;
const CREDENTIAL_POOL_RETRY_MS = 2_000;

/** Codes `runWithProviders` surfaces only once its own fallback ladder is fully exhausted across every provider (not a single provider's transient error) -- §8.3's documented trigger for the Ken Burns last resort. */
const LADDER_EXHAUSTED_CODES = new Set([
  "PROVIDER_UNAVAILABLE",
  "QUOTA_EXHAUSTED",
  "AUTH_INVALID",
  "CONTRACT_CHANGED",
  "CREDENTIAL_UNAVAILABLE",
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
 * Generates one clip for one SceneSubClip. It uses either the shared scene
 * image or that sub-clip's fresh image, and scopes dedupe, take versions,
 * status and selection to subClipId. Provider and fallback attempts both
 * request the sub-clip's duration, never more than five seconds.
 */
export async function processVideoClip(
  payload: VideoClipPayload,
  deps: VideoClipDeps,
): Promise<ProcessVideoClipResult> {
  const { jobId, projectId, sceneId, subClipId, forceRegenerate } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const subClip = await prisma.sceneSubClip.findFirstOrThrow({ where: { id: subClipId, sceneId } });
    if (subClip.durationSec > PROVIDER_CLIP_MAX_SEC || subClip.durationSec <= 0) {
      throw new ProviderError("BAD_INPUT", `sub-clip duration ${subClip.durationSec}s is outside the provider limit`);
    }
    const isMuseDirect = subClip.imageSource === "MUSE_DIRECT";
    await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { clipStatus: "RUNNING" } });

    // Spec Desired behavior §2: a MUSE_DIRECT sub-clip never has (or needs) a
    // selected image asset -- no SCENE_IMAGE job is ever enqueued for it
    // (scenes/run/route.ts's existing "SCENE_IMAGE" / "!== FRESH" filters
    // already skip it). It calls MuseVideoProvider directly with the
    // scene/sub-clip's own imagePrompt text and the project's locked
    // character/object reference images instead of a selected image.
    let selectedImageId: string | null = null;
    let imageAsset: { storageKey: string; width: number | null; height: number | null } | null = null;
    let museRefs: RefImage[] = [];
    let museLockedAssetIds: string[] = [];

    if (!isMuseDirect) {
      selectedImageId = subClip.imageSource === "FRESH" ? subClip.selectedImageId : scene.selectedImageId;
      const missingImageMessage = subClip.imageSource === "FRESH" ? "SUBCLIP_IMAGE_NOT_READY" : "SCENE_IMAGE_NOT_READY";

      if (!selectedImageId) {
        await safeAppendJobEvent(prisma, { jobId, level: "warn", message: missingImageMessage });
        await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { clipStatus: "PENDING" } });
        // Same completion-shaped skip as sceneImage.ts's CHARACTER_NOT_LOCKED
        // path -- without this, Job.status would stay "RUNNING" forever.
        await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
        await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SKIPPED", sceneId, subClipId });
        return { deduped: false, skipped: true };
      }

      const selectedAsset = await prisma.asset.findFirst({ where: { id: selectedImageId, projectId, sceneId, subClipId: subClip.imageSource === "FRESH" ? subClipId : null } });
      if (!selectedAsset) {
        await safeAppendJobEvent(prisma, { jobId, level: "warn", message: missingImageMessage });
        await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { clipStatus: "PENDING" } });
        await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
        await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SKIPPED", sceneId, subClipId });
        return { deduped: false, skipped: true };
      }

      imageAsset = selectedAsset;
      if (selectedAsset.kind !== "SCENE_IMAGE_PROCESSED") {
        const processed = await prisma.asset.findFirst({
          where: { sceneId, subClipId: subClip.imageSource === "FRESH" ? subClipId : null, kind: "SCENE_IMAGE_PROCESSED", inputHash: selectedAsset.inputHash },
          orderBy: { version: "desc" },
        });
        if (processed) imageAsset = processed;
      }
    } else {
      const gathered = await gatherLockedRefs(prisma, s3, scene);
      if (gathered.unlockedCharacterSlugs.length > 0 || gathered.unlockedObjectSlugs.length > 0) {
        await safeAppendJobEvent(prisma, {
          jobId,
          level: "warn",
          message: gathered.unlockedCharacterSlugs.length > 0 ? "CHARACTER_NOT_LOCKED" : "OBJECT_NOT_LOCKED",
          data: { characterSlugs: gathered.unlockedCharacterSlugs, objectSlugs: gathered.unlockedObjectSlugs },
        });
        await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { clipStatus: "PENDING" } });
        await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
        await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SKIPPED", sceneId, subClipId });
        return { deduped: false, skipped: true };
      }
      museRefs = gathered.refs;
      museLockedAssetIds = gathered.lockedAssetIds;
    }

    const styleShort = project.style;
    const styleNoun = project.styleMode === "CARTOON" ? "animation" : "live-action footage";
    // Spec Desired behavior §2: Muse is called "with the scene's
    // imagePrompt text, the project's locked character/object reference
    // images, and the motionPrompt" -- `buildMotionPrompt` needs no image,
    // so the same camera/motion combination every other provider gets is
    // folded in here too, appended to the scene-description text Muse uses
    // in place of a source image.
    const prompt = isMuseDirect
      ? `${subClip.imagePrompt ?? scene.imagePrompt} ${buildMotionPrompt(subClip.motionPrompt, subClip.camera, styleShort, styleNoun)}`
      : buildMotionPrompt(subClip.motionPrompt, subClip.camera, styleShort, styleNoun);
    const negativePrompt = DEFAULT_NEGATIVE_PROMPT;

    // Camera and image selection affect output, so both belong in the hash
    // (Muse's direct-from-prompt path has no camera/image, so its hash is
    // keyed on the prompt text and the sorted locked reference asset ids).
    const inputHash = isMuseDirect
      ? createHash("sha256")
          .update([prompt, negativePrompt, String(subClip.durationSec), [...museLockedAssetIds].sort().join(",")].join("|"))
          .digest("hex")
      : createHash("sha256")
          .update([subClip.motionPrompt, subClip.camera, negativePrompt, String(subClip.durationSec), selectedImageId].join("|"))
          .digest("hex");

    const existingAsset = forceRegenerate
      ? null
      : await prisma.asset.findFirst({
          where: { subClipId, kind: "CLIP", inputHash },
          orderBy: { version: "desc" },
        });

    if (existingAsset) {
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "info",
        message: "SUCCEEDED",
        data: { deduped: true, assetId: existingAsset.id },
      });
      await prisma.sceneSubClip.update({
        where: { id: subClipId },
        data: {
          clipStatus: "SUCCEEDED",
          selectedClipId: subClip.selectedClipId ?? existingAsset.id,
        },
      });
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SUCCEEDED", sceneId, subClipId });
      return { assetId: existingAsset.id, deduped: true, skipped: false, source: existingAsset.source as "GENERATED" | "FALLBACK" };
    }

    let imageBytes: Buffer | undefined;
    let width = 0;
    let height = 0;
    if (!isMuseDirect && imageAsset) {
      imageBytes = await fetchAssetBytes(s3, imageAsset.storageKey);
      const kenBurnsSize = VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].hfSpace480p;
      width = imageAsset.width ?? kenBurnsSize.w;
      height = imageAsset.height ?? kenBurnsSize.h;
    }

    const providers = await getVideoProviders(prisma, { motionProvider: project.motionProvider as "auto" | "muse" });

    interface Attempt {
      video: Buffer;
      source: "GENERATED" | "FALLBACK";
      seed?: number;
      meta: Record<string, unknown>;
      costUsd?: number;
      /** `parseProviderId`'s input: the wrapped-credential provider id for a real generate(), or `"ken_burns"` for the local fallback (no `ProviderCredential` row). */
      providerId: string;
      retryAt?: Date;
    }

    async function attemptGenerate(): Promise<Attempt> {
      const poolDeadline = Date.now() + CREDENTIAL_POOL_WAIT_MS;
      while (true) {
        try {
          let usedProviderId = "unknown";
          const result = await runWithProviders({
            jobKind: "video",
            providers,
            sleep: deps.sleep,
            call: (provider) => {
              usedProviderId = provider.id;
              const aspectRatio = IMAGE_ASPECT_RATIO_BY_LAYOUT[project.layout];
              return provider.generate(
                isMuseDirect
                  ? { prompt, negativePrompt, durationSec: subClip.durationSec, refs: museRefs, steps: DEFAULT_STEPS, aspectRatio }
                  : { image: imageBytes, prompt, negativePrompt, durationSec: subClip.durationSec, steps: DEFAULT_STEPS, aspectRatio },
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
          // Each credential wrapper tries its own account immediately;
          // runWithProviders advances across the full pool. Only when every
          // account is leased do we wait and retry, preserving parallelism
          // up to the number of available accounts.
          if (err instanceof ProviderError && err.code === "CREDENTIAL_UNAVAILABLE" && Date.now() < poolDeadline) {
            await new Promise((resolve) => setTimeout(resolve, CREDENTIAL_POOL_RETRY_MS));
            continue;
          }
          // A MUSE_DIRECT sub-clip has no source image (Meta Muse generates
          // directly from the prompt + refs), so the Ken Burns last resort
          // -- which pans/zooms an existing still -- has nothing to work
          // from; propagate the ladder-exhausted error instead of a
          // fallback that would need an image that was never fetched.
          if (!isMuseDirect && imageBytes && err instanceof ProviderError && LADDER_EXHAUSTED_CODES.has(err.code)) {
            let retryAt: Date | undefined;
            if (err.code === "QUOTA_EXHAUSTED") {
              const quotaRows = await prisma.providerCredential.findMany({
                where: { provider: "hf_space", enabled: true, status: "QUOTA_EXHAUSTED" },
                select: { quotaResetAt: true },
              });
              const resets = quotaRows.map((row) => row.quotaResetAt).filter((value): value is Date => value !== null);
              if (quotaRows.length > 0 && resets.length === quotaRows.length) {
                retryAt = new Date(Math.max(...resets.map((value) => value.getTime())));
              }
            }
            await safeAppendJobEvent(prisma, {
              jobId,
              level: "warn",
              message: "VIDEO_PROVIDERS_EXHAUSTED",
              data: { errorCode: err.code, retryAt: retryAt?.toISOString() ?? null },
            });
            const video = await renderKenBurns(imageBytes, {
              durationSec: subClip.durationSec,
              width,
              height,
              camera: subClip.camera as CameraMove,
            });
            return { video, source: "FALLBACK", meta: {}, providerId: "ken_burns", ...(retryAt ? { retryAt } : {}) };
          }
          throw err;
        }
      }
    }

    async function probeOrInvalid(video: Buffer) {
      const probe = await probeVideo(video);
      if (!isDurationValid(probe.durationSec, subClip.durationSec)) {
        throw new ProviderError(
          "OUTPUT_INVALID",
          `clip duration ${probe.durationSec}s does not match sub-clip duration ${subClip.durationSec}s`,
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

    const videoStorageKey = `projects/${projectId}/scenes/${sceneId}/subclips/${subClipId}/${inputHash}.mp4`;
    await putObject(videoStorageKey, attempt.video, "video/mp4", { client: s3 });

    const lastAsset = await prisma.asset.findFirst({
      where: { subClipId, kind: "CLIP" },
      orderBy: { version: "desc" },
    });
    const version = (lastAsset?.version ?? 0) + 1;

    const { provider: usedProvider, credentialId: usedCredentialId } = parseProviderId(attempt.providerId);

    const clipAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId,
        subClipId,
        kind: "CLIP",
        source: attempt.source,
        provider: usedProvider,
        credentialId: usedCredentialId,
        storageKey: videoStorageKey,
        mime: "video/mp4",
        width: probe.width,
        height: probe.height,
        durationSec: probe.durationSec,
        inputHash,
        params: {
          prompt,
          negativePrompt,
          durationSec: subClip.durationSec,
          seed: attempt.seed ?? null,
          meta: attempt.meta,
        } as object,
        costUsd: attempt.costUsd ?? null,
        version,
      },
    });

    await recordUsage(prisma, {
      projectId,
      credentialId: usedCredentialId,
      provider: usedProvider,
      unitType: "clip",
      units: 1,
      costUsd: attempt.costUsd ?? null,
    });

    await prisma.sceneSubClip.update({
      where: { id: subClipId },
      data: {
        clipStatus: "SUCCEEDED",
        selectedClipId: forceRegenerate ? clipAsset.id : subClip.selectedClipId ?? clipAsset.id,
      },
    });

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "info",
      message: "SUCCEEDED",
      data: { assetId: clipAsset.id, source: attempt.source, provider: usedProvider },
    });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED", provider: usedProvider, credentialId: usedCredentialId });
    await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "SUCCEEDED", sceneId, subClipId });

    return {
      assetId: clipAsset.id,
      deduped: false,
      skipped: false,
      source: attempt.source,
      ...(!forceRegenerate && attempt.retryAt ? {} : attempt.retryAt ? { retryAt: attempt.retryAt } : {}),
    };
  } catch (err) {
    const errorCode = err instanceof ProviderError ? err.code : "UNKNOWN";
    const errorMessage = err instanceof Error ? err.message : String(err);
    const retryAfterSec = err instanceof ProviderError ? err.retryAfterSec : undefined;

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "error",
      message: "FAILED",
      data: { errorCode, errorMessage, retryAfterSec },
    });
    await updateJobStatus(prisma, { jobId, status: "FAILED", errorCode, errorMessage });

    try {
      await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { clipStatus: "FAILED" } });
    } catch (updateErr) {
      logger.error({ jobId, projectId, sceneId, subClipId, err: updateErr }, "SceneSubClip.clipStatus FAILED update failed");
    }

    try {
      await publisher.publishJobProgress({ projectId, type: "VIDEO_CLIP", status: "FAILED", sceneId, subClipId, errorCode, errorMessage, retryAfterSec });
    } catch (publishErr) {
      logger.error({ jobId, projectId, sceneId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
