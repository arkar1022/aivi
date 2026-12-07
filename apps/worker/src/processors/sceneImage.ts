import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import type { Layout, ProviderContext } from "@storyreel/core";
import {
  GEMINI_ASPECT_RATIO_BY_LAYOUT,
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

/** Same real (non-mock) model name `characterImage.ts` folds into `inputHash`, see its own doc comment. */
const GEMINI_IMAGE_MODEL = "gemini-3.1-flash-image";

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
 * "Parts order"), not folded into this prompt body.
 */
function buildScenePrompt(imagePrompt: string, styleBlock: string, aspectLabel: string): string {
  return `${imagePrompt}

Keep every referenced character exactly consistent with their reference image
(face, hair, skin tone, outfit, colors). Single coherent frame from an animated
film. No text, no captions, no speech bubbles, no watermark, no borders.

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
 * (§8.4 D7 "pipeline never blocks on one failed asset"). Builds the §7.2
 * prompt, computes `inputHash` the same way as `characterImage.ts`,
 * dedupe-checks `Asset(kind=SCENE_IMAGE, sceneId, inputHash)` first; else
 * `runWithProviders` -> normalize PNG -> upload as `Asset(kind=SCENE_IMAGE)`,
 * then `cropResizeToSize` to the project's layout's `hfSpace480p` tier ->
 * upload as a second `Asset(kind=SCENE_IMAGE_PROCESSED)`. On success,
 * `Scene.selectedImageId` is set to the raw asset's id only if nothing is
 * already selected, and `Scene.imageStatus = "SUCCEEDED"`.
 */
export async function processSceneImage(
  payload: SceneImagePayload,
  deps: SceneImageDeps,
): Promise<ProcessSceneImageResult> {
  const { jobId, projectId, sceneId, forceRegenerate } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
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
      await prisma.scene.update({ where: { id: sceneId }, data: { imageStatus: "PENDING" } });
      // A "skipped" result is still a normal, non-throwing completion of
      // this job (same bug class the brief names: without this, Job.status
      // would stay "RUNNING" forever on this path, counting against
      // checkConcurrentPipelines just like the never-updated "QUEUED" bug).
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "SKIPPED", sceneId });
      return { deduped: false, skipped: true };
    }

    const styleBlock = (project.story as { style_block?: string } | null)?.style_block ?? "";
    const aspectRatio = GEMINI_ASPECT_RATIO_BY_LAYOUT[project.layout];
    const aspectLabel = ASPECT_LABEL_BY_LAYOUT[project.layout];
    const prompt = buildScenePrompt(scene.imagePrompt, styleBlock, aspectLabel);

    const lockedAssetIds = orderedCharacters.map((c) => c.lockedAssetId as string);
    const sortedLockedAssetIds = [...lockedAssetIds].sort();
    // Assuming: same hash-input convention as characterImage.ts (no
    // separator named by the brief's formula) -- self-consistent across
    // both runs below, only used for this processor's own internal
    // dedupe/cache. Risk: low. Verify by: none needed.
    const inputHash = createHash("sha256")
      .update(["gemini-image", GEMINI_IMAGE_MODEL, prompt, sortedLockedAssetIds.join(","), aspectRatio].join("|"))
      .digest("hex");

    const existingAsset = forceRegenerate
      ? null
      : await prisma.asset.findFirst({
          where: { sceneId, kind: "SCENE_IMAGE", inputHash },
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
          imageStatus: "SUCCEEDED",
          selectedImageId: scene.selectedImageId ?? existingAsset.id,
        },
      });
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "SUCCEEDED", sceneId });
      return { assetId: existingAsset.id, deduped: true, skipped: false };
    }

    const lockedAssets = await prisma.asset.findMany({ where: { id: { in: lockedAssetIds } } });
    const assetsByCharacterId = new Map(lockedAssets.map((a) => [a.id, a]));

    const refs = await Promise.all(
      orderedCharacters.map(async (character) => {
        const asset = assetsByCharacterId.get(character.lockedAssetId as string);
        if (!asset) {
          throw new Error(`Character ${character.id}'s lockedAssetId ${character.lockedAssetId} has no Asset row`);
        }
        return {
          // `GeminiImageProvider` itself prepends the "Reference for
          // {label}: keep this exact appearance." text part (§7.2's "Parts
          // order"; GeminiImageProvider.ts line ~81) -- `label` is just the
          // character's display name, same convention as characterImage.ts.
          label: character.nameEn ?? character.name,
          mime: "image/png",
          data: await fetchAssetBytes(s3, asset.storageKey),
        };
      }),
    );

    const providers = await getImageProviders(prisma, { jobType: "SCENE_IMAGE" });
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

    const rawAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId,
        kind: "SCENE_IMAGE",
        source: "GENERATED",
        storageKey: rawStorageKey,
        mime: "image/png",
        inputHash,
        params: { model: GEMINI_IMAGE_MODEL, prompt, aspectRatio, lockedAssetIds: sortedLockedAssetIds },
        costUsd: result.costUsd ?? null,
        version,
      },
    });

    const { provider: usedProvider, credentialId: usedCredentialId } = parseProviderId(usedProviderId);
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
        kind: "SCENE_IMAGE_PROCESSED",
        source: "GENERATED",
        storageKey: processedStorageKey,
        mime: "image/png",
        width: targetSize.w,
        height: targetSize.h,
        inputHash,
        params: { model: GEMINI_IMAGE_MODEL, prompt, aspectRatio, lockedAssetIds: sortedLockedAssetIds },
        costUsd: null,
        version,
      },
    });

    await prisma.scene.update({
      where: { id: sceneId },
      data: {
        imageStatus: "SUCCEEDED",
        selectedImageId: scene.selectedImageId ?? rawAsset.id,
      },
    });

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "info",
      message: "SUCCEEDED",
      data: { assetId: rawAsset.id, processedAssetId: processedAsset.id },
    });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
    await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "SUCCEEDED", sceneId });

    return { assetId: rawAsset.id, processedAssetId: processedAsset.id, deduped: false, skipped: false };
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
      await prisma.scene.update({ where: { id: sceneId }, data: { imageStatus: "FAILED" } });
    } catch (updateErr) {
      logger.error({ jobId, projectId, sceneId, err: updateErr }, "Scene.imageStatus FAILED update failed");
    }

    try {
      await publisher.publishJobProgress({ projectId, type: "SCENE_IMAGE", status: "FAILED", sceneId });
    } catch (publishErr) {
      logger.error({ jobId, projectId, sceneId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
