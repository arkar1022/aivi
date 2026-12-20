import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import type { ProviderContext } from "@storyreel/core";
import {
  DEFAULT_OPENAI_IMAGE_MODEL,
  DEFAULT_OPENAI_IMAGE_QUALITY,
  IMAGE_ASPECT_RATIO_BY_LAYOUT,
  ProviderError,
  normalizeToPng,
} from "@storyreel/core";
// Deep subpath import, not the package root -- same precedent as
// `characterImage.ts`'s own identical note: `runWithProviders` isn't
// re-exported from `@storyreel/core`'s package root yet, and adding that
// export is outside this task's Files allowed.
import { runWithProviders } from "@storyreel/core/src/pipeline/runWithProviders";
import { findReusableImageAsset } from "../lib/crossProjectReuse";
import { safeAppendJobEvent, updateJobStatus } from "../lib/jobEvents";
import { logger } from "../lib/logger";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { parseProviderId, recordUsage } from "../lib/usageLedger";
import { getImageProviders } from "../providers/imageProviders";

/** OBJECT_IMAGE payload, mirroring `characterImage.ts`'s `characterImagePayloadSchema` scoped to a `StoryObject`. */
export const objectImagePayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  objectId: z.string(),
  /** Mirrors `characterImagePayloadSchema`'s `forceRegenerate` -- skips the inputHash dedupe check below so a "Regenerate" click always produces a new version. */
  forceRegenerate: z.boolean().optional(),
});
export type ObjectImagePayload = z.infer<typeof objectImagePayloadSchema>;

export interface ObjectImageDeps {
  prisma: PrismaClient;
  publisher: RedisPublisher;
  /** Injectable for tests; defaults to `createS3Client()` (points at MinIO locally). */
  s3?: S3Client;
}

export interface ProcessObjectImageResult {
  assetId: string;
  deduped: boolean;
}

/**
 * Object-reference-sheet prompt (spec Chosen approach, quoted verbatim).
 * The framing line depends on the object's `kind`: `location`/`building`
 * get an establishing-view framing (they are places, not graspable props),
 * everything else (`prop`/`vehicle`/`other`) gets the single-object
 * three-quarter-view framing.
 */
function buildObjectPrompt(kind: string, imagePrompt: string, styleBlock: string, hasRefs: boolean): string {
  const framingLine =
    kind === "location" || kind === "building"
      ? "establishing view, no people"
      : "single object only, three-quarter view, plain light background, even soft lighting, no people";
  const refLine = hasRefs
    ? " Match the shape, colors and details of the attached reference photo(s), redrawn in the project style. "
    : "";
  return `Create an object reference image.
${imagePrompt}
${framingLine}, no text, no watermark.
${refLine}

STYLE: ${styleBlock}`;
}

/**
 * The configured OpenAI image model is folded into `inputHash` per
 * ARCHITECTURE.md §8.2 (`sha256(provider, model, prompt, refs, params)`),
 * including mocked runs, to keep cache identities aligned with the
 * configured provider and generation settings. Same module-level constants
 * as `characterImage.ts` -- not re-exported from `@storyreel/core`, so each
 * processor reads its own `process.env` copy.
 */
const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL ?? DEFAULT_OPENAI_IMAGE_MODEL;
const OPENAI_IMAGE_QUALITY = process.env.OPENAI_IMAGE_QUALITY ?? DEFAULT_OPENAI_IMAGE_QUALITY;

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
 * Processes one `object-image` queue OBJECT_IMAGE job: loads the
 * `StoryObject` + its `referenceImageIds`-tagged `ReferenceImage` rows,
 * builds the object-sheet prompt, computes `inputHash` (identical formula
 * to `characterImage.ts`, scoped to this object) and checks for a matching
 * `Asset` first -- a match is reused, skipping generation entirely, no
 * provider call. Otherwise calls `runWithProviders` + `getImageProviders`,
 * normalizes the result to PNG, uploads to S3 (content-addressed key) and
 * persists an `Asset(kind=OBJECT_IMAGE, objectId=…)` row. Same
 * RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish contract as
 * `characterImage.ts`.
 */
export async function processObjectImage(
  payload: ObjectImagePayload,
  deps: ObjectImageDeps,
): Promise<ProcessObjectImageResult> {
  const { jobId, projectId, objectId, forceRegenerate } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const object = await prisma.storyObject.findUniqueOrThrow({ where: { id: objectId } });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    const referenceImages =
      object.referenceImageIds.length > 0
        ? await prisma.referenceImage.findMany({ where: { id: { in: object.referenceImageIds } } })
        : [];

    const styleBlock = (project.story as { style_block?: string } | null)?.style_block ?? "";
    const aspectRatio = IMAGE_ASPECT_RATIO_BY_LAYOUT[project.layout];
    const prompt = buildObjectPrompt(object.kind, object.imagePrompt, styleBlock, referenceImages.length > 0);

    const sortedRefIds = [...object.referenceImageIds].sort();
    // Assuming: identical formula/separator to `characterImage.ts`'s own
    // inputHash (same "Assuming" note there) -- self-consistent across both
    // runs below, never compared cross-system.
    const inputHash = createHash("sha256")
      .update(
        ["openai-image", OPENAI_IMAGE_MODEL, OPENAI_IMAGE_QUALITY, prompt, sortedRefIds.join(","), aspectRatio].join("|"),
      )
      .digest("hex");

    const existingAsset = forceRegenerate
      ? null
      : await prisma.asset.findFirst({
          where: { objectId, kind: "OBJECT_IMAGE", inputHash },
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
      await publisher.publishJobProgress({ projectId, type: "OBJECT_IMAGE", status: "SUCCEEDED" });
      return { assetId: existingAsset.id, deduped: true };
    }

    // Workflow upgrade: cross-project reuse, mirroring `characterImage.ts`'s
    // own identical gate -- same user's own other projects only, and only
    // safe for a pure text-to-image object sheet (no uploaded reference
    // photos).
    if (!forceRegenerate && referenceImages.length === 0) {
      const reusable = await findReusableImageAsset(prisma, {
        userId: project.userId,
        kind: "OBJECT_IMAGE",
        prompt,
        aspectRatio,
      });
      if (reusable) {
        const lastAsset = await prisma.asset.findFirst({
          where: { objectId, kind: "OBJECT_IMAGE" },
          orderBy: { version: "desc" },
        });
        const version = (lastAsset?.version ?? 0) + 1;
        const reusedAsset = await prisma.asset.create({
          data: {
            id: randomUUID(),
            projectId,
            objectId,
            kind: "OBJECT_IMAGE",
            source: "GENERATED",
            provider: reusable.provider,
            credentialId: reusable.credentialId,
            storageKey: reusable.storageKey,
            mime: reusable.mime,
            width: reusable.width,
            height: reusable.height,
            inputHash,
            params: { prompt, aspectRatio, refIds: sortedRefIds, reusedFromAssetId: reusable.sourceAssetId },
            costUsd: 0,
            version,
          },
        });
        await safeAppendJobEvent(prisma, {
          jobId,
          level: "info",
          message: "SUCCEEDED",
          data: { assetId: reusedAsset.id, reusedFromAssetId: reusable.sourceAssetId, provider: reusable.provider },
        });
        await updateJobStatus(prisma, { jobId, status: "SUCCEEDED", provider: reusable.provider, credentialId: reusable.credentialId });
        await publisher.publishJobProgress({ projectId, type: "OBJECT_IMAGE", status: "SUCCEEDED" });
        return { assetId: reusedAsset.id, deduped: true };
      }
    }

    const refs = await Promise.all(
      referenceImages.map(async (ref) => ({
        // Object-sheet refs are the object's OWN photos being matched --
        // same "no per-ref label needed" reasoning as `characterImage.ts`'s
        // own character-sheet refs.
        label: "",
        mime: "image/png",
        data: await fetchReferenceBytes(s3, ref.storageKey),
      })),
    );

    const providers = await getImageProviders(prisma, { jobType: "OBJECT_IMAGE" }, project.imageProvider);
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
    const storageKey = `projects/${projectId}/objects/${objectId}/${inputHash}.png`;
    await putObject(storageKey, png, "image/png", { client: s3 });

    const lastAsset = await prisma.asset.findFirst({
      where: { objectId, kind: "OBJECT_IMAGE" },
      orderBy: { version: "desc" },
    });
    const version = (lastAsset?.version ?? 0) + 1;

    // Bug fix: see sceneImage.ts's identical note -- `params.model` must
    // reflect which provider actually ran (`result.meta`), not the
    // module-level OpenAI constant, now that Cloudflare can win this race.
    const { provider: usedProvider, credentialId: usedCredentialId } = parseProviderId(usedProviderId);

    const asset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        objectId,
        kind: "OBJECT_IMAGE",
        source: "GENERATED",
        provider: usedProvider,
        credentialId: usedCredentialId,
        storageKey,
        mime: "image/png",
        inputHash,
        params: { ...result.meta, prompt, aspectRatio, refIds: sortedRefIds },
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

    await safeAppendJobEvent(prisma, { jobId, level: "info", message: "SUCCEEDED", data: { assetId: asset.id, provider: usedProvider } });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED", provider: usedProvider, credentialId: usedCredentialId });
    await publisher.publishJobProgress({ projectId, type: "OBJECT_IMAGE", status: "SUCCEEDED" });

    return { assetId: asset.id, deduped: false };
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
      await publisher.publishJobProgress({ projectId, type: "OBJECT_IMAGE", status: "FAILED", errorCode, errorMessage, retryAfterSec, provider: "OpenAI Images" });
    } catch (publishErr) {
      logger.error({ jobId, projectId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
