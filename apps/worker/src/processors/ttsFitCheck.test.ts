import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { MockLLMProvider, MockTTSProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, s3Bucket } from "../lib/s3";
import { ttsFitCheckPayloadSchema, processTtsFitCheck } from "./ttsFitCheck";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as sceneImage.test.ts.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

/**
 * Integration test against live Postgres + Redis + MinIO (brief's Test /
 * evidence line), exercising the real TTS processor end to end under
 * `MOCK_PROVIDERS=true`. `MockTTSProvider#synthesize`'s own fixture ignores
 * `ratePercent` (it only derives duration from word count), so this suite
 * replaces it with a fixture that *does* shrink with rate (`scale = 100 /
 * (100 + ratePercent)`, a plausible real-TTS relationship) -- the only way
 * to deterministically exercise the §6.3 `rate_up` branch without a real
 * provider.
 */
describe("processTtsFitCheck", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();

  let userId: string;
  let projectId: string;
  let fitsSceneId: string;
  let overrunSceneId: string;
  let forceSceneId: string;
  let failSceneId: string;
  let severeOverrunSceneId: string;
  let twentySecSceneId: string;
  let synthesizeSpy: MockInstance;

  beforeAll(async () => {
    process.env.MOCK_PROVIDERS = "true";

    synthesizeSpy = vi
      .spyOn(MockTTSProvider.prototype, "synthesize")
      .mockImplementation(async (req: { text: string; ratePercent: number }) => {
        const words = req.text.split(/\s+/).filter(Boolean);
        const baseDurationSec = Math.max(1, words.length * 0.3);
        const scale = 100 / (100 + req.ratePercent);
        const durationSec = baseDurationSec * scale;
        const step = durationSec / Math.max(1, words.length);
        return {
          audio: Buffer.from("fixture-tts-audio"),
          durationSec,
          words: words.map((text, i) => ({ text, start: i * step, end: (i + 1) * step })),
        };
      });

    userId = randomUUID();
    projectId = randomUUID();
    fitsSceneId = randomUUID();
    overrunSceneId = randomUUID();
    forceSceneId = randomUUID();
    failSceneId = randomUUID();
    severeOverrunSceneId = randomUUID();
    twentySecSceneId = randomUUID();

    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 4 TTS integration test project",
        status: "SCENES_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        // Bug fix: every voiceover fixture in this file is plain English
        // placeholder text (word-count/ratio stress tests, never real
        // Burmese), but `Project.language` defaults to "my-MM" when unset.
        // `buildSceneBatchSchema`'s sibling check in ttsFitCheck.ts (the
        // "completeBurmeseLine" gate: a shortened line must end in "။" with
        // no dangling connector) only runs for `language === "my-MM"` --
        // explicit here so these generic fit-strategy tests correctly opt
        // out of a language-specific check none of them are testing.
        language: "en-US",
      },
    });

    await prisma.scene.create({
      data: {
        id: fitsSceneId,
        projectId,
        index: 0,
        durationSec: 10,
        characterSlugs: [],
        setting: "a village square",
        voiceover: "A short line that fits well",
        imagePrompt: "The hero stands in a sunlit village square.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    // 18 words -> base duration 5.4s. targetMaxSec = 5 - 0.3 = 4.7s.
    // rate 0: 5.4s (overrun) -> rate 10: 5.4 * 100/110 = 4.909s (still over)
    // -> rate 20: 5.4 * 100/120 = 4.5s (fits).
    await prisma.scene.create({
      data: {
        id: overrunSceneId,
        projectId,
        index: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "a forest path",
        // Letter suffixes, not digits: `normalizeBurmeseText` spells out
        // digit runs as space-separated Burmese digit words, which would
        // split a token like "word10" into two words and silently change
        // this count.
        voiceover: Array.from({ length: 18 }, (_, i) => `word${String.fromCharCode(97 + i)}`).join(" "),
        imagePrompt: "The hero walks along a forest path.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    await prisma.scene.create({
      data: {
        id: forceSceneId,
        projectId,
        index: 2,
        durationSec: 10,
        characterSlugs: [],
        setting: "a market",
        voiceover: "Another short line that fits.",
        imagePrompt: "The hero haggles in a busy market.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    // 300 words -> base duration 90s. durationSec 3 -> targetMaxSec = 2.7s.
    // Still overruns after rate_up x2 (75s at rate 20) and two VO-Fitter
    // shortens (buildFixtureVoFit's ratio floors at 0.3, so 300 -> 90 -> 27
    // words, 6.75s at rate 20) -- exhausts the §6.3 ladder down to the
    // final "extend_scene" (M8 hardening Task 5 Part 2: always taken now,
    // §8.1 reasoning in ttsFitCheck.ts itself) rather than ever reaching
    // the dead `accept_short` fallback.
    await prisma.scene.create({
      data: {
        id: severeOverrunSceneId,
        projectId,
        index: 4,
        durationSec: 3,
        characterSlugs: [],
        setting: "a mountain pass",
        voiceover: Array.from({ length: 300 }, (_, i) => `w${Math.floor(i / 26)}${String.fromCharCode(97 + (i % 26))}`).join(" "),
        imagePrompt: "The hero climbs a steep mountain pass.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    await prisma.scene.create({
      data: {
        id: failSceneId,
        projectId,
        index: 3,
        durationSec: 10,
        characterSlugs: [],
        setting: "a river bank",
        voiceover: "A line that will fail to synthesize.",
        imagePrompt: "The hero stands at a river bank.",
        motionPrompt: "slow pan",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    await prisma.scene.create({ data: {
      id: twentySecSceneId, projectId, index: 5, durationSec: 20,
      characterSlugs: [], setting: "a long scene", voiceover: Array.from({ length: 100 }, (_, i) => `word${String.fromCharCode(97 + i % 26)}`).join(" "),
      imagePrompt: "A long scene", motionPrompt: "slow pan", imageStatus: "PENDING", clipStatus: "PENDING", audioStatus: "PENDING",
    } });
  });

  afterAll(async () => {
    synthesizeSpy.mockRestore();
    process.env.MOCK_PROVIDERS = previousMock;
    await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("synthesizes within budget on the first call: persists AUDIO + SUBTITLE Assets and marks SUCCEEDED", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId: fitsSceneId,
        type: "TTS",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `TTS:${fitsSceneId}`,
      },
    });
    const callsBefore = synthesizeSpy.mock.calls.length;
    const payload = ttsFitCheckPayloadSchema.parse({ jobId, projectId, sceneId: fitsSceneId });

    const result = await processTtsFitCheck(payload, { prisma, publisher, s3 });

    expect(result.deduped).toBe(false);
    expect(result.assetId).toBeDefined();
    expect(result.subtitleAssetId).toBeDefined();
    expect(synthesizeSpy.mock.calls.length).toBe(callsBefore + 1);

    const audioAsset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
    expect(audioAsset.kind).toBe("AUDIO");
    expect(audioAsset.sceneId).toBe(fitsSceneId);

    const audioObject = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: audioAsset.storageKey }));
    expect(audioObject.ContentLength).toBeGreaterThan(0);

    const subtitleAsset = await prisma.asset.findUniqueOrThrow({ where: { id: result.subtitleAssetId! } });
    expect(subtitleAsset.kind).toBe("SUBTITLE");
    expect(subtitleAsset.mime).toBe("application/x-subrip");

    const subtitleObject = await s3.send(
      new GetObjectCommand({ Bucket: s3Bucket(), Key: subtitleAsset.storageKey }),
    );
    const srt = await subtitleObject.Body!.transformToString();
    expect(srt).toContain("001\n");
    expect(srt).toContain("-->");
    expect(srt).toContain("A short line that fits well");

    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: fitsSceneId } });
    expect(scene.audioStatus).toBe("SUCCEEDED");
    expect(scene.selectedAudioId).toBe(audioAsset.id);

    const events = await prisma.jobEvent.findMany({ where: { jobId }, orderBy: { at: "asc" } });
    expect(events.map((e) => e.message)).toEqual(["RUNNING", "SUCCEEDED"]);

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
    expect(jobRow.startedAt).toBeInstanceOf(Date);
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
  });

  it("overrunning audio exercises the rate_up fit-strategy step before succeeding", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId: overrunSceneId,
        type: "TTS",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `TTS:${overrunSceneId}`,
      },
    });
    const callsBefore = synthesizeSpy.mock.calls.length;
    const payload = ttsFitCheckPayloadSchema.parse({ jobId, projectId, sceneId: overrunSceneId });

    const result = await processTtsFitCheck(payload, { prisma, publisher, s3 });

    // rate 0 (overrun) -> rate 10 (still over) -> rate 20 (fits): 3 calls.
    expect(synthesizeSpy.mock.calls.length).toBe(callsBefore + 3);
    const secondCallRatePercent = synthesizeSpy.mock.calls[callsBefore + 1]![0].ratePercent;
    expect(secondCallRatePercent).toBe(10);

    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: overrunSceneId } });
    expect(scene.audioStatus).toBe("SUCCEEDED");

    const audioAsset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
    expect(audioAsset.durationSec).toBeLessThanOrEqual(4.7);
  });

  it("forceRegenerate: true skips the inputHash dedupe and always creates a new Asset version", async () => {
    const callsBefore = synthesizeSpy.mock.calls.length;

    const jobId1 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId1,
        projectId,
        sceneId: forceSceneId,
        type: "TTS",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `TTS:${forceSceneId}:force-1`,
      },
    });
    const payload1 = ttsFitCheckPayloadSchema.parse({
      jobId: jobId1,
      projectId,
      sceneId: forceSceneId,
      forceRegenerate: true,
    });
    const result1 = await processTtsFitCheck(payload1, { prisma, publisher, s3 });
    expect(result1.deduped).toBe(false);

    const jobId2 = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId2,
        projectId,
        sceneId: forceSceneId,
        type: "TTS",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `TTS:${forceSceneId}:force-2`,
      },
    });
    const payload2 = ttsFitCheckPayloadSchema.parse({
      jobId: jobId2,
      projectId,
      sceneId: forceSceneId,
      forceRegenerate: true,
    });
    const result2 = await processTtsFitCheck(payload2, { prisma, publisher, s3 });
    expect(result2.deduped).toBe(false);
    expect(result2.assetId).not.toBe(result1.assetId);

    expect(synthesizeSpy.mock.calls.length).toBe(callsBefore + 2);

    const asset1 = await prisma.asset.findUniqueOrThrow({ where: { id: result1.assetId! } });
    const asset2 = await prisma.asset.findUniqueOrThrow({ where: { id: result2.assetId! } });
    expect(asset2.version).toBeGreaterThan(asset1.version);
  });

  it("a severe overrun that exhausts rate_up + shorten hits extend_scene (always taken, M8 Task 5 Part 2), not accept_short, and still persists SUCCEEDED audio", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId: severeOverrunSceneId,
        type: "TTS",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `TTS:${severeOverrunSceneId}`,
      },
    });
    const payload = ttsFitCheckPayloadSchema.parse({ jobId, projectId, sceneId: severeOverrunSceneId });

    const result = await processTtsFitCheck(payload, { prisma, publisher, s3 });

    expect(result.deduped).toBe(false);
    expect(result.assetId).toBeDefined();

    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: severeOverrunSceneId } });
    expect(scene.audioStatus).toBe("SUCCEEDED");

    const audioAsset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId! } });
    // Still overrunning: 2.7s target, the fixture never gets under it.
    expect(audioAsset.durationSec).toBeGreaterThan(2.7);

    const events = await prisma.jobEvent.findMany({ where: { jobId }, orderBy: { at: "asc" } });
    expect(events.map((e) => e.message)).toEqual(["RUNNING", "VO_SHORTENED", "VO_SHORTENED", "SCENE_EXTEND_NEEDED", "SUCCEEDED"]);
  });

  it("uses 19.7 seconds and 56 VO units for a 20-second scene", async () => {
    const jobId = randomUUID();
    await prisma.job.create({ data: { id: jobId, projectId, sceneId: twentySecSceneId, type: "TTS", status: "QUEUED", maxAttempts: 4, idempotencyKey: `TTS:${twentySecSceneId}` } });
    const jsonSpy = vi.spyOn(MockLLMProvider.prototype, "json");
    try {
      await processTtsFitCheck(ttsFitCheckPayloadSchema.parse({ jobId, projectId, sceneId: twentySecSceneId }), { prisma, publisher, s3 });
      expect(jsonSpy).toHaveBeenCalled();
      const first = jsonSpy.mock.calls[0]?.[0];
      const input = first?.input[0] as { text: string };
      const body = JSON.parse(input.text) as { max_seconds: number; max_units: number };
      expect(body.max_seconds).toBeCloseTo(19.7);
      expect(body.max_units).toBe(56);
    } finally {
      jsonSpy.mockRestore();
    }
  });

  it("marks Scene.audioStatus FAILED when the provider call throws", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        sceneId: failSceneId,
        type: "TTS",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `TTS:${failSceneId}:fail-1`,
      },
    });
    const payload = ttsFitCheckPayloadSchema.parse({
      jobId,
      projectId,
      sceneId: failSceneId,
      forceRegenerate: true,
    });

    synthesizeSpy.mockImplementationOnce(async () => {
      throw new Error("simulated provider failure");
    });

    await expect(processTtsFitCheck(payload, { prisma, publisher, s3 })).rejects.toThrow(
      "simulated provider failure",
    );

    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: failSceneId } });
    expect(scene.audioStatus).toBe("FAILED");

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("FAILED");
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
    expect(jobRow.errorCode).toBe("UNKNOWN");
    expect(jobRow.errorMessage).toBe("simulated provider failure");
  });
});
