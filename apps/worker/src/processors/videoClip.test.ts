import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { MockVideoProvider, probeVideo, renderKenBurns } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { videoClipPayloadSchema, processVideoClip } from "./videoClip";

// Pass-through wrapper so the fallback test can read the options the
// processor hands `renderKenBurns` (the real render still runs).
vi.mock("@storyreel/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@storyreel/core")>();
  return { ...actual, renderKenBurns: vi.fn(actual.renderKenBurns) };
});

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as sceneImage.test.ts.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// An 8x8 solid-color PNG, base64-encoded -- same fixture bytes as
// sceneImage.test.ts, used both as the scene's processed image and as
// `renderKenBurns`'s own input.
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

const SCENE_DURATION_SEC = 5;

describe("processVideoClip", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();
  // No real backoff sleeps in these tests (video's base backoff is 20s,
  // §8.2) -- same seam `VideoClipDeps.sleep` documents for test use only.
  const noSleep = async () => {};

  let userId: string;
  let projectId: string;
  let generateSpy: MockInstance;
  let realClipVideo: Buffer;

  beforeAll(async () => {
    process.env.MOCK_PROVIDERS = "true";

    // A real, ffprobe-decodable MP4 (unlike MockVideoProvider's own
    // plain-text fixture bytes) -- built once from the same still image the
    // Ken Burns fallback itself renders from, same "spy returns real bytes"
    // technique sceneImage.test.ts uses for images.
    realClipVideo = await renderKenBurns(FIXTURE_PNG, {
      durationSec: SCENE_DURATION_SEC,
      width: 64,
      height: 64,
    });

    generateSpy = vi.spyOn(MockVideoProvider.prototype, "generate").mockImplementation(async (req) => ({
      video: realClipVideo,
      seed: req.seed ?? 42,
      meta: { mock: true, prompt: req.prompt },
      costUsd: 0.02,
    }));

    userId = randomUUID();
    projectId = randomUUID();

    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 3 video integration test project",
        status: "SCENES_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        story: { style_block: "Flat 2D storybook illustration, warm palette, soft lighting." },
      },
    });
  });

  afterAll(async () => {
    generateSpy.mockRestore();
    process.env.MOCK_PROVIDERS = previousMock;
    await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  async function seedSceneWithProcessedImage(index: number): Promise<{ sceneId: string; subClipId: string; imageAssetId: string }> {
    const sceneId = randomUUID();
    const subClipId = randomUUID();
    const imageAssetId = randomUUID();
    const imageKey = `projects/${projectId}/scenes/${sceneId}/processed.png`;
    await putObject(imageKey, FIXTURE_PNG, "image/png", { client: s3 });
    await prisma.asset.create({
      data: {
        id: imageAssetId,
        projectId,
        sceneId,
        kind: "SCENE_IMAGE_PROCESSED",
        source: "GENERATED",
        storageKey: imageKey,
        mime: "image/png",
        width: 64,
        height: 64,
        inputHash: "fixture-image-hash",
        params: {},
        version: 1,
      },
    });
    await prisma.scene.create({
      data: {
        id: sceneId,
        projectId,
        index,
        durationSec: SCENE_DURATION_SEC,
        characterSlugs: [],
        setting: "a village square",
        voiceover: "Once upon a time.",
        imagePrompt: "The hero stands in a sunlit village square.",
        motionPrompt: "The hero waves gently.",
        camera: "slow_push_in",
        imageStatus: "SUCCEEDED",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
        selectedImageId: imageAssetId,
      },
    });
    await prisma.sceneSubClip.create({ data: { id: subClipId, sceneId, order: 1, durationSec: SCENE_DURATION_SEC, motionPrompt: "The hero waves gently.", camera: "slow_push_in", imageSource: "SCENE_IMAGE", clipStatus: "PENDING" } });
    return { sceneId, subClipId, imageAssetId };
  }

  it("generates a CLIP Asset from the real (mock) provider with fetchable S3 bytes and marks the scene SUCCEEDED", async () => {
    const { sceneId, subClipId } = await seedSceneWithProcessedImage(0);
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId,
        type: "VIDEO_CLIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `VIDEO_CLIP:${sceneId}`,
      },
    });
    const payload = videoClipPayloadSchema.parse({ jobId, projectId, sceneId, subClipId });

    const result = await processVideoClip(payload, { prisma, publisher, s3, sleep: noSleep });

    expect(result.skipped).toBe(false);
    expect(result.deduped).toBe(false);
    expect(result.source).toBe("GENERATED");
    expect(result.assetId).toBeDefined();
    expect(generateSpy.mock.calls.at(-1)?.[0].durationSec).toBe(SCENE_DURATION_SEC);

    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
    expect(asset.kind).toBe("CLIP");
    expect(asset.subClipId).toBe(subClipId);
    expect(asset.source).toBe("GENERATED");
    expect(asset.inputHash.length).toBeGreaterThan(0);

    const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
    expect(object.ContentLength).toBeGreaterThan(0);

    const scene = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } });
    expect(scene.clipStatus).toBe("SUCCEEDED");
    expect(scene.selectedClipId).toBe(asset.id);
    expect((await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } })).selectedClipId).toBeNull();

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
    expect(jobRow.startedAt).toBeInstanceOf(Date);
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
  });

  it("falls back to Ken Burns when every provider in the ladder is exhausted, re-probed duration matches the scene", async () => {
    const { sceneId, subClipId } = await seedSceneWithProcessedImage(1);
    // The sub-clip's own camera differs from the scene's legacy column, so
    // the fallback must follow the sub-clip.
    await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { camera: "tilt_down" } });
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId,
        type: "VIDEO_CLIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `VIDEO_CLIP:${sceneId}`,
      },
    });
    const payload = videoClipPayloadSchema.parse({ jobId, projectId, sceneId, subClipId });

    // MOCK_PROVIDERS=true -> exactly one MockVideoProvider, constructed
    // fresh inside `getVideoProviders` per call (so `queueError` on a
    // specific instance can't be reached from here) -- force every
    // `generate()` call to reject via the spy itself instead, for this
    // test only, restored in `finally` below. `runWithProviders`'s video
    // maxAttempts is 4 (§8.2); every attempt on that single provider fails,
    // exhausting the whole ladder (not a single transient error).
    const { ProviderError } = await import("@storyreel/core");
    generateSpy.mockImplementation(async () => {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "mock provider exhausted");
    });

    try {
      const result = await processVideoClip(payload, { prisma, publisher, s3, sleep: noSleep });

      expect(result.skipped).toBe(false);
      expect(result.source).toBe("FALLBACK");
      expect(result.assetId).toBeDefined();
      expect(vi.mocked(renderKenBurns).mock.calls.at(-1)?.[1]).toMatchObject({
        durationSec: SCENE_DURATION_SEC,
        camera: "tilt_down",
      });

      const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
      expect(asset.kind).toBe("CLIP");
      expect(asset.source).toBe("FALLBACK");

      const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
      const bytes = await object.Body!.transformToByteArray();
      const probe = await probeVideo(Buffer.from(bytes));
      expect(Math.abs(probe.durationSec - SCENE_DURATION_SEC)).toBeLessThanOrEqual(1);

      const scene = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } });
      expect(scene.clipStatus).toBe("SUCCEEDED");
    } finally {
      generateSpy.mockImplementation(async (req) => ({
        video: realClipVideo,
        seed: req.seed ?? 42,
        meta: { mock: true, prompt: req.prompt },
        costUsd: 0.02,
      }));
    }
  }, 30_000);

  it("falls back to Ken Burns when every provider in the ladder is exhausted via AUTH_INVALID (every video credential invalid)", async () => {
    const { sceneId, subClipId } = await seedSceneWithProcessedImage(4);
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId,
        type: "VIDEO_CLIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `VIDEO_CLIP:${sceneId}`,
      },
    });
    const payload = videoClipPayloadSchema.parse({ jobId, projectId, sceneId, subClipId });

    // Same single-MockVideoProvider shape as the PROVIDER_UNAVAILABLE ladder
    // test above, but AUTH_INVALID is one of `runWithProviders`'s own
    // IMMEDIATE_FALLBACK_CODES: it moves to the next provider right away (no
    // same-provider retry), and with only one provider configured, that one
    // immediate failure is itself "every provider in the ladder exhausted" --
    // the real-world "every configured video credential invalid/revoked"
    // scenario (§8.3's Ken Burns last resort).
    const { ProviderError } = await import("@storyreel/core");
    generateSpy.mockImplementation(async () => {
      throw new ProviderError("AUTH_INVALID", "mock credential invalid");
    });

    try {
      const result = await processVideoClip(payload, { prisma, publisher, s3, sleep: noSleep });

      expect(result.skipped).toBe(false);
      expect(result.source).toBe("FALLBACK");
      expect(result.assetId).toBeDefined();

      const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
      expect(asset.kind).toBe("CLIP");
      expect(asset.source).toBe("FALLBACK");

      const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
      const bytes = await object.Body!.transformToByteArray();
      const probe = await probeVideo(Buffer.from(bytes));
      expect(Math.abs(probe.durationSec - SCENE_DURATION_SEC)).toBeLessThanOrEqual(1);

      const scene = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } });
      expect(scene.clipStatus).toBe("SUCCEEDED");
    } finally {
      generateSpy.mockImplementation(async (req) => ({
        video: realClipVideo,
        seed: req.seed ?? 42,
        meta: { mock: true, prompt: req.prompt },
        costUsd: 0.02,
      }));
    }
  }, 30_000);

  it("forceRegenerate: true bypasses the inputHash dedupe and always creates a new CLIP Asset version", async () => {
    const { sceneId, subClipId } = await seedSceneWithProcessedImage(2);
    const callsBefore = generateSpy.mock.calls.length;

    const jobId1 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId1,
        projectId,
        sceneId,
        type: "VIDEO_CLIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `VIDEO_CLIP:${sceneId}:force-1`,
      },
    });
    const payload1 = videoClipPayloadSchema.parse({ jobId: jobId1, projectId, sceneId, subClipId, forceRegenerate: true });
    const result1 = await processVideoClip(payload1, { prisma, publisher, s3, sleep: noSleep });
    expect(result1.deduped).toBe(false);

    const jobId2 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId2,
        projectId,
        sceneId,
        type: "VIDEO_CLIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `VIDEO_CLIP:${sceneId}:force-2`,
      },
    });
    const payload2 = videoClipPayloadSchema.parse({ jobId: jobId2, projectId, sceneId, subClipId, forceRegenerate: true });
    const result2 = await processVideoClip(payload2, { prisma, publisher, s3, sleep: noSleep });
    expect(result2.deduped).toBe(false);
    expect(result2.assetId).not.toBe(result1.assetId);

    expect(generateSpy.mock.calls.length).toBe(callsBefore + 2);

    const asset1 = await prisma.asset.findUniqueOrThrow({ where: { id: result1.assetId! } });
    const asset2 = await prisma.asset.findUniqueOrThrow({ where: { id: result2.assetId! } });
    expect(asset2.version).toBeGreaterThan(asset1.version);
  });

  it("skips a scene with no scene-image at all yet with a SCENE_IMAGE_NOT_READY warning, clipStatus stays PENDING", async () => {
    const sceneId = randomUUID();
    await prisma.scene.create({
      data: {
        id: sceneId,
        projectId,
        index: 3,
        durationSec: SCENE_DURATION_SEC,
        characterSlugs: [],
        setting: "a forest path",
        voiceover: "They walked on.",
        imagePrompt: "The sidekick walks along a forest path.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "QUEUED",
        audioStatus: "PENDING",
        selectedImageId: null,
      },
    });
    const subClipId = randomUUID();
    await prisma.sceneSubClip.create({ data: { id: subClipId, sceneId, order: 1, durationSec: SCENE_DURATION_SEC, motionPrompt: "slow pan", camera: "static", imageSource: "SCENE_IMAGE", clipStatus: "QUEUED" } });
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId,
        subClipId,
        type: "VIDEO_CLIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `VIDEO_CLIP:${sceneId}`,
      },
    });
    const payload = videoClipPayloadSchema.parse({ jobId, projectId, sceneId, subClipId });

    const callsBefore = generateSpy.mock.calls.length;
    const result = await processVideoClip(payload, { prisma, publisher, s3, sleep: noSleep });

    expect(result.skipped).toBe(true);
    expect(generateSpy.mock.calls.length).toBe(callsBefore);

    const events = await prisma.jobEvent.findMany({ where: { jobId }, orderBy: { at: "asc" } });
    expect(events.map((e) => e.message)).toEqual(["RUNNING", "SCENE_IMAGE_NOT_READY"]);

    const scene = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } });
    expect(scene.clipStatus).toBe("PENDING");

    const assetCount = await prisma.asset.count({ where: { sceneId, kind: "CLIP" } });
    expect(assetCount).toBe(0);

    // A skip is still a normal completion, not an error -- Job.status must
    // not be left stuck at RUNNING (same bug class this fix addresses).
    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
  });

  it("skips a fresh sub-clip whose own image is not ready", async () => {
    const { sceneId } = await seedSceneWithProcessedImage(5);
    const subClipId = randomUUID();
    await prisma.sceneSubClip.create({ data: { id: subClipId, sceneId, order: 2, durationSec: 5, motionPrompt: "A new view moves", camera: "pan_left", imageSource: "FRESH", imagePrompt: "A new view", imageStatus: "PENDING", clipStatus: "QUEUED" } });
    const jobId = randomUUID();
    await prisma.job.create({ data: { id: jobId, projectId, sceneId, subClipId, type: "VIDEO_CLIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `VIDEO_CLIP:${subClipId}` } });
    const callsBefore = generateSpy.mock.calls.length;
    const result = await processVideoClip(videoClipPayloadSchema.parse({ jobId, projectId, sceneId, subClipId }), { prisma, publisher, s3, sleep: noSleep });
    expect(result.skipped).toBe(true);
    expect(generateSpy.mock.calls.length).toBe(callsBefore);
    expect((await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } })).clipStatus).toBe("PENDING");
    expect((await prisma.job.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("SUCCEEDED");
  });

  it("uses a fresh sub-clip's selected image and its own duration", async () => {
    const { sceneId } = await seedSceneWithProcessedImage(7);
    const subClipId = randomUUID();
    const imageId = randomUUID();
    const key = `projects/${projectId}/scenes/${sceneId}/subclips/${subClipId}/processed.png`;
    await putObject(key, FIXTURE_PNG, "image/png", { client: s3 });
    await prisma.asset.create({ data: { id: imageId, projectId, sceneId, subClipId, kind: "SCENE_IMAGE_PROCESSED", source: "GENERATED", storageKey: key, mime: "image/png", inputHash: `fresh-${imageId}`, params: {}, version: 1 } });
    await prisma.sceneSubClip.create({ data: { id: subClipId, sceneId, order: 2, durationSec: 4, motionPrompt: "New camera move", camera: "pan_left", imageSource: "FRESH", imagePrompt: "New image", imageStatus: "SUCCEEDED", selectedImageId: imageId, clipStatus: "PENDING" } });
    const jobId = randomUUID();
    await prisma.job.create({ data: { id: jobId, projectId, sceneId, subClipId, type: "VIDEO_CLIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `VIDEO_CLIP:${subClipId}` } });
    const result = await processVideoClip(videoClipPayloadSchema.parse({ jobId, projectId, sceneId, subClipId }), { prisma, publisher, s3, sleep: noSleep });
    expect(result.skipped).toBe(false);
    expect(generateSpy.mock.calls.at(-1)?.[0].durationSec).toBe(4);
    const clip = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
    expect(clip.subClipId).toBe(subClipId);
    expect(clip.params).toMatchObject({ durationSec: 4 });
  });

  it("MUSE_DIRECT: skips the scene image entirely, calls the provider with locked refs + folded prompt, no image field", async () => {
    const sceneId = randomUUID();
    const characterId = randomUUID();
    const characterAssetId = randomUUID();
    const characterAssetKey = `projects/${projectId}/characters/${characterId}/${characterAssetId}.png`;
    await putObject(characterAssetKey, FIXTURE_PNG, "image/png", { client: s3 });
    await prisma.asset.create({
      data: {
        id: characterAssetId,
        projectId,
        characterId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        storageKey: characterAssetKey,
        mime: "image/png",
        inputHash: "muse-direct-fixture-hash",
        params: {},
        version: 1,
      },
    });
    await prisma.character.create({
      data: {
        id: characterId,
        projectId,
        slug: "md1",
        name: "Muse Direct Hero",
        nameEn: "Muse Direct Hero",
        role: "protagonist",
        description: "A locked character used for the MUSE_DIRECT sub-clip test.",
        imagePrompt: "Full body character reference sheet.",
        visualAnchor: "A brave hero.",
        referenceImageIds: [],
        lockedAssetId: characterAssetId,
        order: 0,
      },
    });
    await prisma.scene.create({
      data: {
        id: sceneId,
        projectId,
        index: 8,
        durationSec: SCENE_DURATION_SEC,
        characterSlugs: ["md1"],
        setting: "a riverbank at dusk",
        voiceover: "A lantern drifted on the water.",
        imagePrompt: "The hero watches a lantern drift down the river.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "QUEUED",
        audioStatus: "PENDING",
        selectedImageId: null,
      },
    });
    const subClipId = randomUUID();
    await prisma.sceneSubClip.create({
      data: {
        id: subClipId,
        sceneId,
        order: 1,
        durationSec: SCENE_DURATION_SEC,
        motionPrompt: "The lantern drifts gently on the current.",
        camera: "slow_push_in",
        imageSource: "MUSE_DIRECT",
        clipStatus: "QUEUED",
      },
    });
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId,
        subClipId,
        type: "VIDEO_CLIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `VIDEO_CLIP:${subClipId}`,
      },
    });
    const payload = videoClipPayloadSchema.parse({ jobId, projectId, sceneId, subClipId });

    const sceneImageAssetCountBefore = await prisma.asset.count({ where: { sceneId, kind: { in: ["SCENE_IMAGE", "SCENE_IMAGE_PROCESSED"] } } });
    const result = await processVideoClip(payload, { prisma, publisher, s3, sleep: noSleep });

    expect(result.skipped).toBe(false);
    expect(result.assetId).toBeDefined();

    // No scene-image asset was ever fetched/created for this sub-clip.
    const sceneImageAssetCountAfter = await prisma.asset.count({ where: { sceneId, kind: { in: ["SCENE_IMAGE", "SCENE_IMAGE_PROCESSED"] } } });
    expect(sceneImageAssetCountAfter).toBe(sceneImageAssetCountBefore);

    // gatherLockedRefs() reached the provider call: locked character ref present, no image field.
    const call = generateSpy.mock.calls.at(-1)?.[0] as { image?: unknown; refs?: { label: string }[]; prompt: string };
    expect(call.image).toBeUndefined();
    expect(call.refs).toHaveLength(1);
    expect(call.refs?.[0]?.label).toBe("Muse Direct Hero");
    // Prompt folds in the sub-clip's own motionPrompt + camera, same as every other provider.
    expect(call.prompt).toContain("The hero watches a lantern drift down the river.");
    expect(call.prompt).toContain("The lantern drifts gently on the current.");
    expect(call.prompt).toContain("slow gentle push-in");

    const subClip = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: subClipId } });
    expect(subClip.clipStatus).toBe("SUCCEEDED");
    expect(subClip.selectedImageId).toBeNull();
  });

  it("concurrent jobs for one scene select independent sub-clips and version per sub-clip", async () => {
    const { sceneId, subClipId: firstId } = await seedSceneWithProcessedImage(6);
    const secondId = randomUUID();
    await prisma.sceneSubClip.create({ data: { id: secondId, sceneId, order: 2, durationSec: 5, motionPrompt: "A second camera move", camera: "pan_right", imageSource: "SCENE_IMAGE", clipStatus: "PENDING" } });
    const ids = [firstId, secondId];
    const jobIds = [randomUUID(), randomUUID()];
    await Promise.all(ids.map((subClipId, i) => prisma.job.create({ data: { id: jobIds[i]!, projectId, sceneId, subClipId, type: "VIDEO_CLIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `VIDEO_CLIP:${subClipId}` } })));
    await Promise.all(ids.map((subClipId, i) => processVideoClip(videoClipPayloadSchema.parse({ jobId: jobIds[i]!, projectId, sceneId, subClipId }), { prisma, publisher, s3, sleep: noSleep })));
    const rows = await prisma.sceneSubClip.findMany({ where: { id: { in: ids } }, orderBy: { order: "asc" } });
    expect(rows.map((row) => row.clipStatus)).toEqual(["SUCCEEDED", "SUCCEEDED"]);
    expect(rows[0]?.selectedClipId).not.toBe(rows[1]?.selectedClipId);
    const assets = await prisma.asset.findMany({ where: { subClipId: { in: ids }, kind: "CLIP" } });
    expect(assets.map((asset) => asset.version)).toEqual([1, 1]);
  });
});
