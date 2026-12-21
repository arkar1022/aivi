import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import type { Layout, ProviderContext } from "@storyreel/core";
import {
  IMAGE_ASPECT_RATIO_BY_LAYOUT,
  DEFAULT_OPENAI_IMAGE_MODEL,
  DEFAULT_OPENAI_IMAGE_QUALITY,
  ProviderError,
  VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER,
  cropResizeToSize,
  normalizeToPng,
} from "@storyreel/core";
// Deep subpath import, not the package root -- same precedent as
// characterImage.ts: `runWithProviders` isn't re-exported from
// `@storyreel/core`'s package root yet, and adding that export is outside
// this task's Files allowed.
import { runWithProviders } from "@storyreel/core/src/pipeline/runWithProviders";
import { safeAppendJobEvent, updateJobStatus } from "../lib/jobEvents";
import { logger } from "../lib/logger";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { parseProviderId, recordUsage } from "../lib/usageLedger";
import { getImageProviders } from "../providers/imageProviders";

/** Real SCENE_IMAGE payload (ARCHITECTURE.md §4.4 / §11 "enqueue SCENE_IMAGE"). */
export const sceneImagePayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  sceneId: z.string(),
  /** Set by `scenes/[sid]/image/retry/route.ts` -- skips the inputHash dedupe check below so a retry/regenerate click always produces a new version. */
  forceRegenerate: z.boolean().optional(),
  /** When set, this job generates the image for ONE `SceneSubClip` (imageSource FRESH) instead of the scene's own shared image. */
  subClipId: z.string().optional(),
});
export type SceneImagePayload = z.infer<typeof sceneImagePayloadSchema>;

export interface SceneImageDeps {
  prisma: PrismaClient;
  publisher: RedisPublisher;
  /** Injectable for tests; defaults to `createS3Client()` (points at MinIO locally). */
  s3?: S3Client;
}

export interface ProcessSceneImageResult {
  /** Undefined when every referenced character is unlocked (skipped, not failed). */
  assetId?: string;
  processedAssetId?: string;
  deduped: boolean;
  skipped: boolean;
}

/** Same configured image model `characterImage.ts` folds into `inputHash`. */
const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL ?? DEFAULT_OPENAI_IMAGE_MODEL;
const OPENAI_IMAGE_QUALITY = process.env.OPENAI_IMAGE_QUALITY ?? DEFAULT_OPENAI_IMAGE_QUALITY;

/** ARCHITECTURE.md §7's aspect label, used in AGENT_PROMPTS §7.2's "ASPECT:" line. */
const ASPECT_LABEL_BY_LAYOUT: Record<Layout, string> = {
  LANDSCAPE: "Landscape (16:9)",
  PORTRAIT: "Portrait (9:16)",
  SQUARE: "Square (1:1)",
};

/**
 * Transcribed verbatim from AGENT_PROMPTS.md §7.2's scene-image template.
 * The per-character "Reference for {name_en}: keep this exact appearance."
 * lines are prepended by the caller as separate text parts (see §7.2's
 * "Parts order"), not folded into this prompt body. When at least one
 * object ref is attached, one extra consistency sentence for objects is
 * appended (Task 7's spec); with zero object refs the prompt stays
 * byte-identical to before Task 7.
 */
function buildScenePrompt(
  imagePrompt: string,
  styleBlock: string,
  aspectLabel: string,
  hasObjectRefs: boolean,
): string {
  return `${imagePrompt}

Keep every referenced character exactly consistent with their reference image
(face, hair, skin tone, outfit, colors). Single coherent frame from an animated
film. No text, no captions, no speech bubbles, no watermark, no borders.${
    hasObjectRefs
      ? "\nKeep every referenced object exactly consistent with its reference image (shape, colors, materials, markings)."
      : ""
  }

STYLE: ${styleBlock}
ASPECT: ${aspectLabel} composition, main action centered.`;
}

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

/** Collects a Node `Readable` (the AWS SDK v3 Node response stream shape) into a single Buffer. */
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
 * Processes one `scene-image` queue SCENE_IMAGE job: loads the `Scene` + its
 * `characterSlugs`-matched `Character` rows, keeping only those with a
 * `lockedAssetId` set (first 14, per the Goal's speaking-order
 * approximation) -- a scene referencing an unlocked character is skipped
 * with a `"CHARACTER_NOT_LOCKED"` warning JobEvent, never a hard failure
 * (§8.4 D7 "pipeline never blocks on one failed asset"). Characters and the
 * scene's `objectSlugs`-matched `StoryObject` rows then share a single
 * **joint 14-reference cap**: characters always fill the cap first, objects
 * fill whatever slots remain. An unlocked in-cap object is likewise skipped
 * with an `"OBJECT_NOT_LOCKED"` warning JobEvent (checked only after the
 * character lock check passes), and any object dropped purely for being
 * over the joint cap produces an info `"REFS_TRUNCATED"` JobEvent. Builds
 * the §7.2 prompt, computes `inputHash` the same way as
 * `characterImage.ts` (folding in the sorted union of character + in-cap
 * object locked asset ids), dedupe-checks `Asset(kind=SCENE_IMAGE, sceneId,
 * inputHash)` first; else `runWithProviders` -> normalize PNG -> upload as
 * `Asset(kind=SCENE_IMAGE)`, then `cropResizeToSize` to the project's
 * layout's `hfSpace480p` tier -> upload as a second
 * `Asset(kind=SCENE_IMAGE_PROCESSED)`. On success, `Scene.selectedImageId`
 * is set to the raw asset's id only if nothing is already selected, and
 * `Scene.imageStatus = "SUCCEEDED"`.
 *
 * When `payload.subClipId` is set, the job targets that one FRESH
 * `SceneSubClip` instead: its own `imagePrompt` replaces `scene.imagePrompt`
 * in the prompt (style block and the scene's character/object refs are
 * unchanged -- there is no per-sub-clip character list), both Asset rows
 * carry that `subClipId` (scene-level ones carry `subClipId: null`), the
 * dedupe check is scoped by it, and every status/selection write goes to
 * the `SceneSubClip` row rather than the `Scene`.
 */
export async function processSceneImage(
  payload: SceneImagePayload,
  deps: SceneImageDeps,
): Promise<ProcessSceneImageResult> {
  const { jobId, projectId, sceneId, forceRegenerate } = payload;
  const subClipId = payload.subClipId ?? null;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  /** Writes image status/selection to the targeted sub-clip, else the scene. */
  const updateImageTarget = (data: { imageStatus: "PENDING" | "SUCCEEDED" | "FAILED"; selectedImageId?: string | null }) =>
    subClipId
      ? prisma.sceneSubClip.update({ where: { id: subClipId }, data })
      : prisma.scene.update({ where: { id: sceneId }, data });

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
    const subClip = subClipId
      ? await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } })
      : null;
    if (subClip && (subClip.sceneId !== sceneId || subClip.imageSource !== "FRESH" || !subClip.imagePrompt)) {
      throw new Error(`SceneSubClip ${subClip.id} is not a FRESH sub-clip of scene ${sceneId} with an imagePrompt`);
    }
    // The currently selected image of whichever row this job targets.
    const currentSelectedImageId = subClip ? subClip.selectedImageId : scene.selectedImageId;
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    const allCharacters =
      scene.characterSlugs.length > 0
        ? await prisma.character.findMany({ where: { projectId, slug: { in: scene.characterSlugs } } })
        : [];
    const charactersBySlug = new Map(allCharacters.map((c) => [c.slug, c]));
    // Preserve the scene's own `characterSlugs` order (the Goal's
    // "first 14 by the scene's own characterSlugs order" approximation for
    // speaking priority), then cap at 14 (AGENT_PROMPTS §7.2's reference
    // image limit).
    const orderedCharacters = scene.characterSlugs
      .map((slug) => charactersBySlug.get(slug))
      .filter((c): c is NonNullable<typeof c> => c !== undefined)
      .slice(0, 14);

    const unlocked = orderedCharacters.filter((c) => !c.lockedAssetId);
    if (unlocked.length > 0) {
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "warn",
        message: "CHARACTER_NOT_LOCKED",
        data: { characterSlugs: unlocked.map((c) => c.slug) },
      });
      await updateImageTarget({ imageStatus: "PENDING" });
      // A "skipped" result is still a normal, non-throwing completion of
      // this job (same bug class the brief names: without this, Job.status
      // would stay "RUNNING" forever on this path, counting against
      // checkConcurrentPipelines just like the never-updated "QUEUED" bug).
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "SKIPPED", sceneId, subClipId });
      return { deduped: false, skipped: true };
    }

    // Objects fill the remaining slots of the joint 14-reference cap --
    // characters always come first (checked above).
    const allObjects =
      scene.objectSlugs.length > 0
        ? await prisma.storyObject.findMany({ where: { projectId, slug: { in: scene.objectSlugs } } })
        : [];
    const objectsBySlug = new Map(allObjects.map((o) => [o.slug, o]));
    const orderedObjects = scene.objectSlugs
      .map((slug) => objectsBySlug.get(slug))
      .filter((o): o is NonNullable<typeof o> => o !== undefined);
    const inCapObjects = orderedObjects.slice(0, 14 - orderedCharacters.length);
    const droppedObjects = orderedObjects.slice(inCapObjects.length);

    const unlockedObjects = inCapObjects.filter((o) => !o.lockedAssetId);
    if (unlockedObjects.length > 0) {
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "warn",
        message: "OBJECT_NOT_LOCKED",
        data: { objectSlugs: unlockedObjects.map((o) => o.slug) },
      });
      await updateImageTarget({ imageStatus: "PENDING" });
      // Same "skipped is still a normal completion" reasoning as the
      // CHARACTER_NOT_LOCKED branch above.
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "SKIPPED", sceneId, subClipId });
      return { deduped: false, skipped: true };
    }

    if (droppedObjects.length > 0) {
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "info",
        message: "REFS_TRUNCATED",
        data: { droppedObjectSlugs: droppedObjects.map((o) => o.slug) },
      });
    }

    const styleBlock = (project.story as { style_block?: string } | null)?.style_block ?? "";
    const aspectRatio = IMAGE_ASPECT_RATIO_BY_LAYOUT[project.layout];
    const aspectLabel = ASPECT_LABEL_BY_LAYOUT[project.layout];
    const prompt = buildScenePrompt(subClip?.imagePrompt ?? scene.imagePrompt, styleBlock, aspectLabel, inCapObjects.length > 0);

    const characterLockedAssetIds = orderedCharacters.map((c) => c.lockedAssetId as string);
    const objectLockedAssetIds = inCapObjects.map((o) => o.lockedAssetId as string);
    const lockedAssetIds = [...characterLockedAssetIds, ...objectLockedAssetIds];
    const sortedLockedAssetIds = [...lockedAssetIds].sort();
    // Assuming: same hash-input convention as characterImage.ts (no
    // separator named by the brief's formula) -- self-consistent across
    // both runs below, only used for this processor's own internal
    // dedupe/cache. Risk: low. Verify by: none needed.
    const inputHash = createHash("sha256")
      .update(
        ["openai-image", OPENAI_IMAGE_MODEL, OPENAI_IMAGE_QUALITY, prompt, sortedLockedAssetIds.join(","), aspectRatio].join("|"),
      )
      .digest("hex");

    const existingAsset = forceRegenerate
      ? null
      : await prisma.asset.findFirst({
          where: { sceneId, kind: "SCENE_IMAGE", inputHash, subClipId },
          orderBy: { version: "desc" },
        });

    if (existingAsset) {
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "info",
        message: "SUCCEEDED",
        data: { deduped: true, assetId: existingAsset.id },
      });
      await updateImageTarget({
        imageStatus: "SUCCEEDED",
        selectedImageId: currentSelectedImageId ?? existingAsset.id,
      });
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "SUCCEEDED", sceneId, subClipId });
      return { assetId: existingAsset.id, deduped: true, skipped: false };
    }

    const lockedAssets = await prisma.asset.findMany({ where: { id: { in: lockedAssetIds } } });
    const assetsByCharacterId = new Map(lockedAssets.map((a) => [a.id, a]));

    const characterRefs = await Promise.all(
      orderedCharacters.map(async (character) => {
        const asset = assetsByCharacterId.get(character.lockedAssetId as string);
        if (!asset) {
          throw new Error(`Character ${character.id}'s lockedAssetId ${character.lockedAssetId} has no Asset row`);
        }
        return {
          // OpenAIImageProvider turns this into a prompt instruction
          // alongside the corresponding reference image.
          label: character.nameEn ?? character.name,
          mime: "image/png",
          data: await fetchAssetBytes(s3, asset.storageKey),
        };
      }),
    );

    const objectRefs = await Promise.all(
      inCapObjects.map(async (object) => {
        const asset = assetsByCharacterId.get(object.lockedAssetId as string);
        if (!asset) {
          throw new Error(`Object ${object.id}'s lockedAssetId ${object.lockedAssetId} has no Asset row`);
        }
        return {
          label: object.nameEn,
          mime: "image/png",
          data: await fetchAssetBytes(s3, asset.storageKey),
          kind: "object" as const,
        };
      }),
    );

    // Characters always come first (joint 14-reference cap, Task 7's spec).
    const refs = [...characterRefs, ...objectRefs];

    const providers = await getImageProviders(prisma, { jobType: "SCENE_IMAGE" }, project.imageProvider);
    let usedProviderId = "unknown";
    const result = await runWithProviders({
      jobKind: "image",
      providers,
      call: (provider) => {
        usedProviderId = provider.id;
        return provider.generate({ prompt, refs, aspectRatio }, providerContext());
      },
    });

    const png = await normalizeToPng(result.image);
    const rawStorageKey = `projects/${projectId}/scenes/${sceneId}/${inputHash}.png`;
    await putObject(rawStorageKey, png, "image/png", { client: s3 });

    const lastAsset = await prisma.asset.findFirst({
      where: { sceneId, kind: "SCENE_IMAGE" },
      orderBy: { version: "desc" },
    });
    const version = (lastAsset?.version ?? 0) + 1;

    // Bug fix: `params.model` was previously hardcoded to the module-level
    // `OPENAI_IMAGE_MODEL` constant regardless of which provider actually
    // ran -- harmless while OpenAI was the only option, but false labelling
    // the moment a free alternative (e.g. Cloudflare) wins the race instead.
    // `result.meta` is each `ImageProvider`'s own real, per-call metadata
    // (`{model: this.model, ...}`); `usedProvider` is this call's actual
    // provider id (e.g. "cloudflare", "openai"), computed before the first
    // Asset write so both can be persisted accurately. Written to the
    // schema's own top-level `Asset.provider`/`credentialId` columns (never
    // populated anywhere before this -- the same previously-unused-column
    // pattern `Job.provider`/`credentialId` had), not nested in `params`.
    const { provider: usedProvider, credentialId: usedCredentialId } = parseProviderId(usedProviderId);

    const rawAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId,
        subClipId,
        kind: "SCENE_IMAGE",
        source: "GENERATED",
        provider: usedProvider,
        credentialId: usedCredentialId,
        storageKey: rawStorageKey,
        mime: "image/png",
        inputHash,
        params: { ...result.meta, prompt, aspectRatio, lockedAssetIds: sortedLockedAssetIds },
        costUsd: result.costUsd ?? null,
        version,
      },
    });

    await recordUsage(prisma, {
      projectId,
      credentialId: usedCredentialId,
      provider: usedProvider,
      unitType: "image",
      units: 1,
      costUsd: result.costUsd ?? null,
    });

    const targetSize = VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].hfSpace480p;
    const processedPng = await cropResizeToSize(png, targetSize);
    const processedStorageKey = `projects/${projectId}/scenes/${sceneId}/${inputHash}-processed.png`;
    await putObject(processedStorageKey, processedPng, "image/png", { client: s3 });

    const processedAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId,
        subClipId,
        kind: "SCENE_IMAGE_PROCESSED",
        source: "GENERATED",
        provider: usedProvider,
        credentialId: usedCredentialId,
        storageKey: processedStorageKey,
        mime: "image/png",
        width: targetSize.w,
        height: targetSize.h,
        inputHash,
        params: { ...result.meta, prompt, aspectRatio, lockedAssetIds: sortedLockedAssetIds },
        costUsd: null,
        version,
      },
    });

    await updateImageTarget({
      imageStatus: "SUCCEEDED",
      // A forced regeneration creates the newest take; make it active only
      // after generation succeeds. Keep the previous selection on failure.
      selectedImageId: forceRegenerate ? rawAsset.id : currentSelectedImageId ?? rawAsset.id,
    });

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "info",
      message: "SUCCEEDED",
      data: { assetId: rawAsset.id, processedAssetId: processedAsset.id, provider: usedProvider },
    });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED", provider: usedProvider, credentialId: usedCredentialId });
    await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "SUCCEEDED", sceneId, subClipId });

    return { assetId: rawAsset.id, processedAssetId: processedAsset.id, deduped: false, skipped: false };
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
      await updateImageTarget({ imageStatus: "FAILED" });
    } catch (updateErr) {
      logger.error({ jobId, projectId, sceneId, subClipId, err: updateErr }, "imageStatus FAILED update failed");
    }

    try {
      await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "FAILED", sceneId, subClipId, errorCode, errorMessage, retryAfterSec, provider: "OpenAI Images" });
    } catch (publishErr) {
      logger.error({ jobId, projectId, sceneId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
