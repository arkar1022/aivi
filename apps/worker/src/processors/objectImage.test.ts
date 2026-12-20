import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { MockImageProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { objectImagePayloadSchema, processObjectImage } from "./objectImage";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as `characterImage.test.ts`'s identical note.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// An 8x8 solid-color PNG, base64-encoded -- same fixture bytes as
// `characterImage.test.ts`'s own `FIXTURE_PNG`.
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

/**
 * Integration test against live Postgres + Redis + MinIO (brief's Test /
 * evidence line), exercising the real OBJECT_IMAGE processor end to end
 * under `MOCK_PROVIDERS=true`. Structural copy of `characterImage.test.ts`'s
 * three cases, plus a fourth covering `findReusableImageAsset`'s
 * cross-project reuse path (same spy-on-`MockImageProvider.prototype.
 * generate` approach as `characterImage.test.ts` -- see its own doc comment
 * for why).
 */
describe("processObjectImage", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();

  let userId: string;
  let projectId: string;
  let objectId: string;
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
    objectId = randomUUID();
    referenceImageId = randomUUID();
    const refKey = `projects/${projectId}/refs/${referenceImageId}-fixture.png`;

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
    await prisma.storyObject.create({
      data: {
        id: objectId,
        projectId,
        slug: "o1",
        name: "ဓားတံ",
        nameEn: "Magic Sword",
        kind: "prop",
        description: "The story's magic sword.",
        imagePrompt: "A glowing enchanted sword with a jeweled hilt.",
        visualAnchor: "A silver blade with a blue glow, consistent across every scene.",
        referenceImageIds: [],
        order: 0,
      },
    });
  });

  afterAll(async () => {
    generateSpy.mockRestore();
    process.env.MOCK_PROVIDERS = previousMock;
    await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.storyObject.deleteMany({ where: { projectId } });
    await prisma.referenceImage.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("generates an OBJECT_IMAGE Asset with a real, fetchable S3 object and a non-empty inputHash", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "OBJECT_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `OBJECT_IMAGE:${objectId}`,
      },
    });
    const payload = objectImagePayloadSchema.parse({ jobId, projectId, objectId });

    const result = await processObjectImage(payload, { prisma, publisher, s3 });

    expect(result.deduped).toBe(false);
    expect(generateSpy).toHaveBeenCalledTimes(1);

    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId } });
    expect(asset.kind).toBe("OBJECT_IMAGE");
    expect(asset.objectId).toBe(objectId);
    expect(asset.characterId).toBeNull();
    expect(asset.projectId).toBe(projectId);
    expect(asset.storageKey).toMatch(new RegExp(`^projects/${projectId}/objects/${objectId}/`));
    expect(asset.inputHash.length).toBeGreaterThan(0);

    const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
    expect(object.ContentLength).toBeGreaterThan(0);

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
    expect(jobRow.startedAt).toBeInstanceOf(Date);
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
  });

  it("dedupes a second run with the same inputs: no new Asset row, no second provider call", async () => {
    const before = await prisma.asset.count({ where: { objectId, kind: "OBJECT_IMAGE" } });
    expect(before).toBe(1);

    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "OBJECT_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `OBJECT_IMAGE:${objectId}:rerun`,
      },
    });
    const payload = objectImagePayloadSchema.parse({ jobId, projectId, objectId });
    const result = await processObjectImage(payload, { prisma, publisher, s3 });

    expect(result.deduped).toBe(true);
    expect(generateSpy).toHaveBeenCalledTimes(1); // unchanged -- no second provider call

    const after = await prisma.asset.count({ where: { objectId, kind: "OBJECT_IMAGE" } });
    expect(after).toBe(1);

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
  });

  it("forceRegenerate: true skips the inputHash dedupe and always creates a new Asset version", async () => {
    const before = await prisma.asset.count({ where: { objectId, kind: "OBJECT_IMAGE" } });
    const callsBefore = generateSpy.mock.calls.length;

    const jobId1 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId1,
        projectId,
        type: "OBJECT_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `OBJECT_IMAGE:${objectId}:force-1`,
      },
    });
    const payload1 = objectImagePayloadSchema.parse({
      jobId: jobId1,
      projectId,
      objectId,
      forceRegenerate: true,
    });
    const result1 = await processObjectImage(payload1, { prisma, publisher, s3 });
    expect(result1.deduped).toBe(false);

    const jobId2 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId2,
        projectId,
        type: "OBJECT_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `OBJECT_IMAGE:${objectId}:force-2`,
      },
    });
    const payload2 = objectImagePayloadSchema.parse({
      jobId: jobId2,
      projectId,
      objectId,
      forceRegenerate: true,
    });
    const result2 = await processObjectImage(payload2, { prisma, publisher, s3 });
    expect(result2.deduped).toBe(false);
    expect(result2.assetId).not.toBe(result1.assetId);

    expect(generateSpy.mock.calls.length).toBe(callsBefore + 2); // each force run called the provider

    const after = await prisma.asset.count({ where: { objectId, kind: "OBJECT_IMAGE" } });
    expect(after).toBe(before + 2);

    const asset1 = await prisma.asset.findUniqueOrThrow({ where: { id: result1.assetId } });
    const asset2 = await prisma.asset.findUniqueOrThrow({ where: { id: result2.assetId } });
    expect(asset2.version).toBeGreaterThan(asset1.version);
  });

  it("reuses a matching OBJECT_IMAGE Asset generated in a different project owned by the same user, with no provider call", async () => {
    const otherProjectId = randomUUID();
    const otherObjectId = randomUUID();
    const otherAssetId = randomUUID();

    await prisma.project.create({
      data: {
        id: otherProjectId,
        userId, // same user as the main test project -- cross-project reuse is scoped to one user's own projects
        title: "Task 6 cross-project reuse source project",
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
    await prisma.storyObject.create({
      data: {
        id: otherObjectId,
        projectId: otherProjectId,
        slug: "o1",
        name: "လက်နက်",
        nameEn: "Golden Shield",
        kind: "prop",
        description: "A reused prop, byte-identical prompt text to this test's own object below.",
        // Same imagePrompt + kind + no refs as the fixture object created
        // below, in the SAME project -- the prompt text (and therefore the
        // reuse match on `params.prompt`/`params.aspectRatio`) must be
        // identical, so a brand-new object row with these exact fields is
        // created here rather than reusing `objectId` from the suite above
        // (whose asset already exists under its own inputHash).
        imagePrompt: "A radiant golden shield etched with ancient runes.",
        visualAnchor: "A round golden shield, consistent across every scene.",
        referenceImageIds: [],
        order: 0,
      },
    });

    const aspectRatio = "16:9"; // IMAGE_ASPECT_RATIO_BY_LAYOUT.LANDSCAPE -- matches this test project's own `layout: "LANDSCAPE"`
    const reusePrompt = `Create an object reference image.
A radiant golden shield etched with ancient runes.
single object only, three-quarter view, plain light background, even soft lighting, no people, no text, no watermark.


STYLE: Flat 2D storybook illustration, warm palette, soft lighting.`;

    await putObject(`projects/${otherProjectId}/objects/${otherObjectId}/seed.png`, FIXTURE_PNG, "image/png", { client: s3 });
    await prisma.asset.create({
      data: {
        id: otherAssetId,
        projectId: otherProjectId,
        objectId: otherObjectId,
        kind: "OBJECT_IMAGE",
        source: "GENERATED",
        provider: "openai",
        credentialId: null,
        storageKey: `projects/${otherProjectId}/objects/${otherObjectId}/seed.png`,
        mime: "image/png",
        inputHash: "seed-hash",
        params: { prompt: reusePrompt, aspectRatio, refIds: [] },
        costUsd: 0.02,
        version: 1,
      },
    });

    const thisObjectId = randomUUID();
    await prisma.storyObject.create({
      data: {
        id: thisObjectId,
        projectId,
        slug: "o2",
        name: "လက်နက်",
        nameEn: "Golden Shield",
        kind: "prop",
        description: "This project's own object, same prompt-shaping fields as the seeded reuse source above.",
        imagePrompt: "A radiant golden shield etched with ancient runes.",
        visualAnchor: "A round golden shield, consistent across every scene.",
        referenceImageIds: [],
        order: 1,
      },
    });

    const callsBefore = generateSpy.mock.calls.length;
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "OBJECT_IMAGE",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `OBJECT_IMAGE:${thisObjectId}:reuse`,
      },
    });
    const payload = objectImagePayloadSchema.parse({ jobId, projectId, objectId: thisObjectId });

    const result = await processObjectImage(payload, { prisma, publisher, s3 });

    expect(generateSpy.mock.calls.length).toBe(callsBefore); // no provider call -- reused
    expect(result.deduped).toBe(true);

    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId } });
    expect(Number(asset.costUsd)).toBe(0);
    expect((asset.params as { reusedFromAssetId?: string }).reusedFromAssetId).toBe(otherAssetId);

    await prisma.asset.deleteMany({ where: { projectId: otherProjectId } });
    await prisma.storyObject.deleteMany({ where: { projectId: otherProjectId } });
    await prisma.project.deleteMany({ where: { id: otherProjectId } });
  });
});
