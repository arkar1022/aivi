import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { MockImageProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { sceneImagePayloadSchema, processSceneImage } from "./sceneImage";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as characterImage.test.ts.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// An 8x8 solid-color PNG, base64-encoded. A real, decodable image, unlike
// `MockImageProvider`'s own plain-text fixture bytes (see the spy below --
// same technique as characterImage.test.ts, per the Lead's note 1).
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

/**
 * Reads a PNG's width/height straight from its IHDR chunk (bytes 16-23,
 * big-endian) -- avoids adding a `sharp` dependency to apps/worker (only
 * `@storyreel/core` has one; see s3.ts's own doc comment on cross-package
 * duplication) just to assert the processed Asset's dimensions.
 */
function pngDimensions(buffer: Buffer): { width: number; height: number } {
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * Integration test against live Postgres + Redis + MinIO (brief's Test /
 * evidence line), exercising the real SCENE_IMAGE processor end to end
 * under `MOCK_PROVIDERS=true`. Seeds a `Scene` + a locked `Character` (with
 * a real S3 asset from a Task-4-style fixture) and a second scene with an
 * unlocked character.
 */
describe("processSceneImage", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();

  let userId: string;
  let projectId: string;
  let lockedCharacterId: string;
  let lockedCharacterAssetId: string;
  let unlockedCharacterId: string;
  let sceneWithLockedCharacterId: string;
  let sceneWithUnlockedCharacterId: string;
  let generateSpy: MockInstance;

  beforeAll(async () => {
    process.env.MOCK_PROVIDERS = "true";

    generateSpy = vi.spyOn(MockImageProvider.prototype, "generate").mockImplementation(async (req) => ({
      image: FIXTURE_PNG,
      mime: "image/png",
      meta: { mock: true, prompt: req.prompt },
      costUsd: 0.01,
    }));

    userId = randomUUID();
    projectId = randomUUID();
    lockedCharacterId = randomUUID();
    unlockedCharacterId = randomUUID();
    lockedCharacterAssetId = randomUUID();
    sceneWithLockedCharacterId = randomUUID();
    sceneWithUnlockedCharacterId = randomUUID();

    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 6 integration test project",
        status: "CHARACTERS_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        story: { style_block: "Flat 2D storybook illustration, warm palette, soft lighting." },
      },
    });

    const lockedAssetKey = `projects/${projectId}/characters/${lockedCharacterId}/${lockedCharacterAssetId}.png`;
    await putObject(lockedAssetKey, FIXTURE_PNG, "image/png", { client: s3 });
    await prisma.asset.create({
      data: {
        id: lockedCharacterAssetId,
        projectId,
        characterId: lockedCharacterId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        storageKey: lockedAssetKey,
        mime: "image/png",
        inputHash: "fixture-hash",
        params: {},
        version: 1,
      },
    });

    await prisma.character.create({
      data: {
        id: lockedCharacterId,
        projectId,
        slug: "c1",
        name: "ဇာတ်ဆောင်",
        nameEn: "Lead Character",
        role: "protagonist",
        description: "The story's main character.",
        imagePrompt: "Full body character reference sheet, front-facing neutral pose.",
        visualAnchor: "A brave young hero in bright clothing, consistent across every scene.",
        referenceImageIds: [],
        lockedAssetId: lockedCharacterAssetId,
        order: 0,
      },
    });

    await prisma.character.create({
      data: {
        id: unlockedCharacterId,
        projectId,
        slug: "c2",
        name: "ဒုတိယ",
        nameEn: "Second Character",
        role: "supporting",
        description: "A supporting character with no locked image yet.",
        imagePrompt: "Full body character reference sheet.",
        visualAnchor: "An older sidekick.",
        referenceImageIds: [],
        lockedAssetId: null,
        order: 1,
      },
    });

    await prisma.scene.create({
      data: {
        id: sceneWithLockedCharacterId,
        projectId,
        index: 0,
        durationSec: 5,
        characterSlugs: ["c1"],
        setting: "a village square",
        voiceover: "Once upon a time.",
        imagePrompt: "The hero stands in a sunlit village square.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    await prisma.scene.create({
      data: {
        id: sceneWithUnlockedCharacterId,
        projectId,
        index: 1,
        durationSec: 5,
        characterSlugs: ["c2"],
        setting: "a forest path",
        voiceover: "They walked on.",
        imagePrompt: "The sidekick walks along a forest path.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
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

  it("generates SCENE_IMAGE + SCENE_IMAGE_PROCESSED Assets, auto-selects, and marks the scene SUCCEEDED", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId: sceneWithLockedCharacterId,
        type: "SCENE_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `SCENE_IMAGE:${sceneWithLockedCharacterId}`,
      },
    });
    const payload = sceneImagePayloadSchema.parse({ jobId, projectId, sceneId: sceneWithLockedCharacterId });

    const result = await processSceneImage(payload, { prisma, publisher, s3 });

    expect(result.skipped).toBe(false);
    expect(result.deduped).toBe(false);
    expect(result.assetId).toBeDefined();
    expect(result.processedAssetId).toBeDefined();
    expect(generateSpy).toHaveBeenCalledTimes(1);

    const rawAsset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
    expect(rawAsset.kind).toBe("SCENE_IMAGE");
    expect(rawAsset.sceneId).toBe(sceneWithLockedCharacterId);

    const rawObject = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: rawAsset.storageKey }));
    expect(rawObject.ContentLength).toBeGreaterThan(0);

    const processedAsset = await prisma.asset.findUniqueOrThrow({ where: { id: result.processedAssetId! } });
    expect(processedAsset.kind).toBe("SCENE_IMAGE_PROCESSED");

    const processedObject = await s3.send(
      new GetObjectCommand({ Bucket: s3Bucket(), Key: processedAsset.storageKey }),
    );
    const processedBytes = await processedObject.Body!.transformToByteArray();
    const dimensions = pngDimensions(Buffer.from(processedBytes));
    // LANDSCAPE's hfSpace480p tier, ARCHITECTURE.md §7's table
    // (packages/core/src/media/sizes.ts).
    expect(dimensions.width).toBe(832);
    expect(dimensions.height).toBe(480);

    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneWithLockedCharacterId } });
    expect(scene.imageStatus).toBe("SUCCEEDED");
    expect(scene.selectedImageId).toBe(rawAsset.id);

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
    expect(jobRow.startedAt).toBeInstanceOf(Date);
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
  });

  it("skips a scene referencing an unlocked character with a CHARACTER_NOT_LOCKED warning, not a failure", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId: sceneWithUnlockedCharacterId,
        type: "SCENE_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `SCENE_IMAGE:${sceneWithUnlockedCharacterId}`,
      },
    });
    const payload = sceneImagePayloadSchema.parse({ jobId, projectId, sceneId: sceneWithUnlockedCharacterId });

    const callsBefore = generateSpy.mock.calls.length;
    const result = await processSceneImage(payload, { prisma, publisher, s3 });

    expect(result.skipped).toBe(true);
    expect(generateSpy.mock.calls.length).toBe(callsBefore); // no provider call

    const events = await prisma.jobEvent.findMany({ where: { jobId }, orderBy: { at: "asc" } });
    expect(events.map((e) => e.message)).toEqual(["RUNNING", "CHARACTER_NOT_LOCKED"]);

    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneWithUnlockedCharacterId } });
    expect(scene.imageStatus).toBe("PENDING");
    expect(scene.selectedImageId).toBeNull();

    const assetCount = await prisma.asset.count({ where: { sceneId: sceneWithUnlockedCharacterId } });
    expect(assetCount).toBe(0);

    // A skip is still a normal completion, not an error -- Job.status must
    // not be left stuck at RUNNING (same bug class this fix addresses).
    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
  });

  it("forceRegenerate: true skips the inputHash dedupe and always creates a new Asset version", async () => {
    const callsBefore = generateSpy.mock.calls.length;

    const jobId1 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId1,
        projectId,
        sceneId: sceneWithLockedCharacterId,
        type: "SCENE_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `SCENE_IMAGE:${sceneWithLockedCharacterId}:force-1`,
      },
    });
    const payload1 = sceneImagePayloadSchema.parse({
      jobId: jobId1,
      projectId,
      sceneId: sceneWithLockedCharacterId,
      forceRegenerate: true,
    });
    const result1 = await processSceneImage(payload1, { prisma, publisher, s3 });
    expect(result1.deduped).toBe(false);

    const jobId2 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId2,
        projectId,
        sceneId: sceneWithLockedCharacterId,
        type: "SCENE_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `SCENE_IMAGE:${sceneWithLockedCharacterId}:force-2`,
      },
    });
    const payload2 = sceneImagePayloadSchema.parse({
      jobId: jobId2,
      projectId,
      sceneId: sceneWithLockedCharacterId,
      forceRegenerate: true,
    });
    const result2 = await processSceneImage(payload2, { prisma, publisher, s3 });
    expect(result2.deduped).toBe(false);
    expect(result2.assetId).not.toBe(result1.assetId);

    expect(generateSpy.mock.calls.length).toBe(callsBefore + 2); // each force run called the provider

    const asset1 = await prisma.asset.findUniqueOrThrow({ where: { id: result1.assetId! } });
    const asset2 = await prisma.asset.findUniqueOrThrow({ where: { id: result2.assetId! } });
    expect(asset2.version).toBeGreaterThan(asset1.version);
  });

  it("marks Scene.imageStatus FAILED when the provider call throws", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId: sceneWithLockedCharacterId,
        type: "SCENE_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `SCENE_IMAGE:${sceneWithLockedCharacterId}:fail-1`,
      },
    });
    const payload = sceneImagePayloadSchema.parse({
      jobId,
      projectId,
      sceneId: sceneWithLockedCharacterId,
      forceRegenerate: true,
    });

    generateSpy.mockImplementationOnce(async () => {
      throw new Error("simulated provider failure");
    });

    await expect(processSceneImage(payload, { prisma, publisher, s3 })).rejects.toThrow(
      "simulated provider failure",
    );

    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneWithLockedCharacterId } });
    expect(scene.imageStatus).toBe("FAILED");

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("FAILED");
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
    expect(jobRow.errorCode).toBe("UNKNOWN");
    expect(jobRow.errorMessage).toBe("simulated provider failure");
  });
});
