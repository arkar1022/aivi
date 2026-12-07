import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { MockImageProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { characterImagePayloadSchema, processCharacterImage } from "./characterImage";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service
// (the brief's own Command never prefixes env vars, and no package here
// loads a .env for S3_* the way @prisma/client auto-loads packages/db/.env
// for DATABASE_URL) -- set only if the environment hasn't already.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// An 8x8 solid-color PNG, base64-encoded (built once via sharp, not a
// runtime dependency of this test -- apps/worker has no `sharp` dependency
// of its own, only @storyreel/core does). A real, decodable image, unlike
// MockImageProvider's own plain-text fixture bytes (see the spy below).
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

/**
 * Integration test against live Postgres + Redis + MinIO (brief's Test /
 * evidence line), exercising the real CHARACTER_IMAGE processor end to end
 * under `MOCK_PROVIDERS=true`.
 *
 * `MockImageProvider`'s own fixture (`Buffer.from("storyreel-mock-image-
 * fixture")`, packages/core/src/providers/mock/mockImageProvider.ts) is
 * plain text, not a decodable image -- `normalizeToPng` (sharp) throws on
 * it ("Input buffer contains unsupported image format"). Rather than edit
 * that shared, already-reviewed Task 3 fixture (out of this task's Files
 * allowed), this test spies on `MockImageProvider.prototype.generate` --
 * exactly the "provider-call spy" the Test/evidence line already asks for
 * to count calls -- and has that same spy resolve with a real, decodable
 * PNG buffer instead of the class's own placeholder bytes.
 */
describe("processCharacterImage", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();

  let userId: string;
  let projectId: string;
  let characterId: string;
  let referenceImageId: string;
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
    characterId = randomUUID();
    referenceImageId = randomUUID();
    const refKey = `projects/${projectId}/refs/${referenceImageId}-fixture.png`;

    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 4 integration test project",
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

    await putObject(refKey, FIXTURE_PNG, "image/png", { client: s3 });
    await prisma.referenceImage.create({
      data: {
        id: referenceImageId,
        projectId,
        storageKey: refKey,
        tag: "CHARACTER",
        width: 32,
        height: 32,
      },
    });
    await prisma.character.create({
      data: {
        id: characterId,
        projectId,
        slug: "c1",
        name: "ဇာတ်ဆောင်",
        nameEn: "Lead Character",
        role: "protagonist",
        description: "The story's main character.",
        imagePrompt: "Full body character reference sheet, front-facing neutral pose.",
        visualAnchor: "A brave young hero in bright clothing, consistent across every scene.",
        referenceImageIds: [referenceImageId],
        order: 0,
      },
    });
  });

  afterAll(async () => {
    generateSpy.mockRestore();
    process.env.MOCK_PROVIDERS = previousMock;
    await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.asset.deleteMany({ where: { characterId } });
    await prisma.character.deleteMany({ where: { projectId } });
    await prisma.referenceImage.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("generates a CHARACTER_IMAGE Asset with a real, fetchable S3 object and a non-empty inputHash", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "CHARACTER_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `CHARACTER_IMAGE:${characterId}`,
      },
    });
    const payload = characterImagePayloadSchema.parse({ jobId, projectId, characterId });

    const result = await processCharacterImage(payload, { prisma, publisher, s3 });

    expect(result.deduped).toBe(false);
    expect(generateSpy).toHaveBeenCalledTimes(1);

    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId } });
    expect(asset.kind).toBe("CHARACTER_IMAGE");
    expect(asset.characterId).toBe(characterId);
    expect(asset.projectId).toBe(projectId);
    expect(asset.storageKey).toMatch(new RegExp(`^projects/${projectId}/characters/${characterId}/`));
    expect(asset.inputHash.length).toBeGreaterThan(0);

    const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
    expect(object.ContentLength).toBeGreaterThan(0);

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
    expect(jobRow.startedAt).toBeInstanceOf(Date);
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
  });

  it("dedupes a second run with the same inputs: no new Asset row, no second provider call", async () => {
    const before = await prisma.asset.count({ where: { characterId, kind: "CHARACTER_IMAGE" } });
    expect(before).toBe(1);

    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "CHARACTER_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `CHARACTER_IMAGE:${characterId}:rerun`,
      },
    });
    const payload = characterImagePayloadSchema.parse({ jobId, projectId, characterId });
    const result = await processCharacterImage(payload, { prisma, publisher, s3 });

    expect(result.deduped).toBe(true);
    expect(generateSpy).toHaveBeenCalledTimes(1); // unchanged -- no second provider call

    const after = await prisma.asset.count({ where: { characterId, kind: "CHARACTER_IMAGE" } });
    expect(after).toBe(1);

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
  });

  it("forceRegenerate: true skips the inputHash dedupe and always creates a new Asset version", async () => {
    const before = await prisma.asset.count({ where: { characterId, kind: "CHARACTER_IMAGE" } });
    const callsBefore = generateSpy.mock.calls.length;

    const jobId1 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId1,
        projectId,
        type: "CHARACTER_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `CHARACTER_IMAGE:${characterId}:force-1`,
      },
    });
    const payload1 = characterImagePayloadSchema.parse({
      jobId: jobId1,
      projectId,
      characterId,
      forceRegenerate: true,
    });
    const result1 = await processCharacterImage(payload1, { prisma, publisher, s3 });
    expect(result1.deduped).toBe(false);

    const jobId2 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId2,
        projectId,
        type: "CHARACTER_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `CHARACTER_IMAGE:${characterId}:force-2`,
      },
    });
    const payload2 = characterImagePayloadSchema.parse({
      jobId: jobId2,
      projectId,
      characterId,
      forceRegenerate: true,
    });
    const result2 = await processCharacterImage(payload2, { prisma, publisher, s3 });
    expect(result2.deduped).toBe(false);
    expect(result2.assetId).not.toBe(result1.assetId);

    expect(generateSpy.mock.calls.length).toBe(callsBefore + 2); // each force run called the provider

    const after = await prisma.asset.count({ where: { characterId, kind: "CHARACTER_IMAGE" } });
    expect(after).toBe(before + 2);

    const asset1 = await prisma.asset.findUniqueOrThrow({ where: { id: result1.assetId } });
    const asset2 = await prisma.asset.findUniqueOrThrow({ where: { id: result2.assetId } });
    expect(asset2.version).toBeGreaterThan(asset1.version);
  });
});
