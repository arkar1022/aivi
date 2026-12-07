import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import type { ProviderContext } from "@storyreel/core";
import { GEMINI_ASPECT_RATIO_BY_LAYOUT, ProviderError, normalizeToPng } from "@storyreel/core";
// Deep subpath import, not the package root -- same precedent as
// `sceneScript.ts`'s `@storyreel/core/src/text/burmeseSyllables`:
// `runWithProviders` isn't re-exported from `@storyreel/core`'s package
// root (`src/types/index.ts`) yet, and adding that export is outside this
// task's Files allowed.
import { runWithProviders } from "@storyreel/core/src/pipeline/runWithProviders";
import { safeAppendJobEvent, updateJobStatus } from "../lib/jobEvents";
import { logger } from "../lib/logger";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { parseProviderId, recordUsage } from "../lib/usageLedger";
import { getImageProviders } from "../providers/imageProviders";

/** Real CHARACTER_IMAGE payload (ARCHITECTURE.md §4.2 / §11 "enqueue CHARACTER_IMAGE"). */
export const characterImagePayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  characterId: z.string(),
  /** Set by `characters/generate/route.ts` when the caller posted `force: true` -- skips the inputHash dedupe check below so a "Regenerate" click always produces a new version. */
  forceRegenerate: z.boolean().optional(),
});
export type CharacterImagePayload = z.infer<typeof characterImagePayloadSchema>;

export interface CharacterImageDeps {
  prisma: PrismaClient;
  publisher: RedisPublisher;
  /** Injectable for tests; defaults to `createS3Client()` (points at MinIO locally). */
  s3?: S3Client;
}

export interface ProcessCharacterImageResult {
  assetId: string;
  deduped: boolean;
}

/**
 * Transcribed verbatim from AGENT_PROMPTS.md §7.1's character-reference-sheet
 * template. `style_block` comes from `Project.story.style_block` (the
 * STORY_PLAN LLM output, already persisted by `storyPlan.ts`).
 */
function buildCharacterPrompt(imagePrompt: string, styleBlock: string, hasRefs: boolean): string {
  const refLine = hasRefs
    ? " Match the face, hair and outfit of the attached reference photo(s), redrawn in the project style. "
    : "";
  return `Create a character reference image.
${imagePrompt}
Full body, standing, front view, neutral pose, arms relaxed, plain light
background, even soft lighting, no text, no watermark, single character only.
${refLine}

STYLE: ${styleBlock}`;
}

/**
 * The real (non-mock) model name `GeminiImageProvider`'s own `DEFAULT_MODEL`
 * uses (packages/core/src/providers/gemini/GeminiImageProvider.ts). Folded
 * into `inputHash` per ARCHITECTURE.md §8.2 (`sha256(provider, model,
 * prompt, refs, params)`) even under `MOCK_PROVIDERS=true`, so a real run
 * later dedupes against the same hash the mock run already cached under --
 * never left out just because this milestone's tests run mocked.
 */
const GEMINI_IMAGE_MODEL = "gemini-3.1-flash-image";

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

async function fetchReferenceBytes(client: S3Client, storageKey: string): Promise<Buffer> {
  const res = await client.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: storageKey }));
  return streamToBuffer(res.Body);
}

/**
 * Processes one `character-image` queue CHARACTER_IMAGE job: loads the
 * `Character` + its `referenceImageIds`-tagged `ReferenceImage` rows,
 * builds the §7.1 prompt, computes `inputHash` (§8.2 idempotency rule) and
 * checks for a matching `Asset` first (§8.2 "no double spend" -- a match is
 * reused, skipping generation entirely, no provider call). Otherwise calls
 * `runWithProviders` + `getImageProviders`, normalizes the result to PNG,
 * uploads to S3 (content-addressed key) and persists an
 * `Asset(kind=CHARACTER_IMAGE)` row. Same RUNNING/SUCCEEDED/FAILED JobEvent
 * + SSE-publish contract as `storyPlan.ts`/`sceneScript.ts`.
 */
export async function processCharacterImage(
  payload: CharacterImagePayload,
  deps: CharacterImageDeps,
): Promise<ProcessCharacterImageResult> {
  const { jobId, projectId, characterId, forceRegenerate } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const character = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    const referenceImages =
      character.referenceImageIds.length > 0
        ? await prisma.referenceImage.findMany({ where: { id: { in: character.referenceImageIds } } })
        : [];

    const styleBlock = (project.story as { style_block?: string } | null)?.style_block ?? "";
    const aspectRatio = GEMINI_ASPECT_RATIO_BY_LAYOUT[project.layout];
    const prompt = buildCharacterPrompt(character.imagePrompt, styleBlock, referenceImages.length > 0);

    const sortedRefIds = [...character.referenceImageIds].sort();
    // Assuming: the hashed parts are joined with "|" -- the brief's formula
    // (`sha256(provider, model, prompt, refs, params)`) names the inputs
    // but not a separator. Risk: low -- inputHash is only used for this
    // processor's own internal dedupe/cache, never compared cross-system.
    // Verify by: none needed, it's self-consistent across both runs below.
    const inputHash = createHash("sha256")
      .update(["gemini-image", GEMINI_IMAGE_MODEL, prompt, sortedRefIds.join(","), aspectRatio].join("|"))
      .digest("hex");

    const existingAsset = forceRegenerate
      ? null
      : await prisma.asset.findFirst({
          where: { characterId, kind: "CHARACTER_IMAGE", inputHash },
          orderBy: { version: "desc" },
        });

    if (existingAsset) {
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "info",
        message: "SUCCEEDED",
        data: { deduped: true, assetId: existingAsset.id },
      });
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "CHARACTER_IMAGE", status: "SUCCEEDED" });
      return { assetId: existingAsset.id, deduped: true };
    }

    const refs = await Promise.all(
      referenceImages.map(async (ref) => ({
        // §7.1's character-sheet refs are the character's OWN photos being
        // matched -- no per-ref "Reference for X" label text applies (that
        // line is §7.2's scene-image convention only); `label: ""` tells
        // `GeminiImageProvider` to send the inlineData part alone.
        label: "",
        mime: "image/png",
        data: await fetchReferenceBytes(s3, ref.storageKey),
      })),
    );

    const providers = await getImageProviders(prisma, { jobType: "CHARACTER_IMAGE" });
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
    const storageKey = `projects/${projectId}/characters/${characterId}/${inputHash}.png`;
    await putObject(storageKey, png, "image/png", { client: s3 });

    const lastAsset = await prisma.asset.findFirst({
      where: { characterId, kind: "CHARACTER_IMAGE" },
      orderBy: { version: "desc" },
    });
    const version = (lastAsset?.version ?? 0) + 1;

    const asset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        characterId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        storageKey,
        mime: "image/png",
        inputHash,
        params: { model: GEMINI_IMAGE_MODEL, prompt, aspectRatio, refIds: sortedRefIds },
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

    await safeAppendJobEvent(prisma, { jobId, level: "info", message: "SUCCEEDED", data: { assetId: asset.id } });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
    await publisher.publishJobProgress({ projectId, type: "CHARACTER_IMAGE", status: "SUCCEEDED" });

    return { assetId: asset.id, deduped: false };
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
      await publisher.publishJobProgress({ projectId, type: "CHARACTER_IMAGE", status: "FAILED" });
    } catch (publishErr) {
      logger.error({ jobId, projectId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
