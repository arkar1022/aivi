import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { MockImageProvider, MockLLMProvider, MockTTSProvider, MockVideoProvider, assembleEdl, probeVideo, renderKenBurns } from "@storyreel/core";
import type { Asset, Scene } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, s3Bucket } from "../lib/s3";
import { processSceneScript, sceneScriptPayloadSchema } from "./sceneScript";
import { processSceneImage, sceneImagePayloadSchema } from "./sceneImage";
import { processVideoClip, videoClipPayloadSchema } from "./videoClip";
import { processTtsFitCheck, ttsFitCheckPayloadSchema } from "./ttsFitCheck";
import { processRender, renderPayloadSchema } from "./render";

const execFileAsync = promisify(execFile);
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as render.test.ts/videoClip.test.ts.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// Same 8x8 PNG fixture as sceneImage.test.ts/videoClip.test.ts.
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

/** Real WAV via ffmpeg's `sine` source -- same technique as render.test.ts. */
async function generateToneWav(durationSec: number): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-multiclip-fixture-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const outputPath = join(dir, "tone.wav");
  try {
    await execFileAsync("ffmpeg", ["-f", "lavfi", "-i", `sine=frequency=440:duration=${durationSec}`, "-ar", "44100", outputPath]);
    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const sceneBatchScene = {
  characters: [],
  speaker_slug: null,
  objects: [],
  setting_slug: null,
  shot_type: "wide",
  mood: "calm",
  sfx_hint: null,
  on_screen_text: null,
  continuity_note: null,
};

/**
 * Spec end-to-end acceptance: a mock-provider project whose script has one
 * 12s scene (4+4+4 s sub-clips, the third fresh) and one 5s scene runs the
 * real SCENE_SCRIPT -> SCENE_IMAGE -> VIDEO_CLIP -> TTS processors, then
 * `assembleEdl` and a real ffmpeg RENDER, against live Postgres + Redis +
 * MinIO. Mock providers are spied to return real, decodable bytes (same
 * technique as each processor's own suite).
 */
describe("multi-clip scene end to end", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();
  const noSleep = async () => {};

  const userId = randomUUID();
  const projectId = randomUUID();
  const spies: MockInstance[] = [];

  async function createJob(type: "SCENE_SCRIPT" | "SCENE_IMAGE" | "VIDEO_CLIP" | "TTS" | "RENDER", extra: { sceneId?: string; subClipId?: string } = {}): Promise<string> {
    const jobId = randomUUID();
    await prisma.job.create({
      data: { id: jobId, projectId, ...extra, type, status: "QUEUED", maxAttempts: 4, idempotencyKey: `${type}:${jobId}` },
    });
    return jobId;
  }

  beforeAll(async () => {
    process.env.MOCK_PROVIDERS = "true";

    spies.push(
      vi.spyOn(MockImageProvider.prototype, "generate").mockImplementation(async (req) => ({
        image: FIXTURE_PNG,
        mime: "image/png",
        meta: { mock: true, prompt: req.prompt },
        costUsd: 0.01,
      })),
      // A real MP4 of exactly the requested sub-clip length, so
      // processVideoClip's own probed-duration check passes per sub-clip.
      vi.spyOn(MockVideoProvider.prototype, "generate").mockImplementation(async (req) => ({
        video: await renderKenBurns(FIXTURE_PNG, { durationSec: req.durationSec, width: 64, height: 64 }),
        seed: req.seed ?? 42,
        meta: { mock: true, prompt: req.prompt },
        costUsd: 0.02,
      })),
      vi.spyOn(MockTTSProvider.prototype, "synthesize").mockImplementation(async (req: { text: string }) => {
        const words = req.text.split(/\s+/).filter(Boolean);
        const durationSec = Math.max(1, words.length * 0.3);
        const step = durationSec / words.length;
        return {
          audio: await generateToneWav(durationSec),
          durationSec,
          words: words.map((text, i) => ({ text, start: i * step, end: (i + 1) * step })),
        };
      }),
    );

    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Multi-clip scene end-to-end test project",
        status: "STORY_READY",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        // sceneCountFor(16) = ceil(16/8) = 2 -- the queued scene_batch's two
        // scenes satisfy the "indices exactly 1..sceneCount" check.
        targetSeconds: 16,
        genre: "folk tale",
        audience: "kids",
        brief: "A grandmother teaches her grandchild an old folk tale.",
        language: "en-US",
        story: { style_block: "Flat 2D storybook illustration, warm palette, soft lighting." },
      },
    });
  });

  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    process.env.MOCK_PROVIDERS = previousMock;
    await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.sceneSubClip.deleteMany({ where: { scene: { projectId } } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("ends with 4 sub-clip CLIP assets, a 4-entry EDL, and an MP4 whose duration matches the EDL", async () => {
    // 1. Script: one 12s scene (4+4+4, third fresh) and one 5s scene.
    const llm = new MockLLMProvider();
    llm.queueResult({
      scenes: [
        {
          ...sceneBatchScene,
          index: 1,
          act: 1,
          duration_sec: 12,
          sub_clips: [
            { order: 1, duration_sec: 4, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1a: gentle camera motion.", camera: "static" },
            { order: 2, duration_sec: 4, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 1b: slow pan left.", camera: "pan_left" },
            { order: 3, duration_sec: 4, image_source: "fresh", image_prompt: "Scene 1c: a fresh close-up composition.", motion_prompt: "Scene 1c: slow push in.", camera: "slow_push_in" },
          ],
          voiceover: "A grandmother begins an old tale by the fire.",
          image_prompt: "Scene 1: a cozy hut lit by a warm fire.",
        },
        {
          ...sceneBatchScene,
          index: 2,
          act: 1,
          duration_sec: 5,
          sub_clips: [
            { order: 1, duration_sec: 5, image_source: "scene_image", image_prompt: null, motion_prompt: "Scene 2: slow zoom out.", camera: "static" },
          ],
          voiceover: "The child listens closely.",
          image_prompt: "Scene 2: a child listening by the fire.",
        },
      ],
    });
    const scriptJobId = await createJob("SCENE_SCRIPT");
    await processSceneScript(sceneScriptPayloadSchema.parse({ jobId: scriptJobId, projectId }), { prisma, llm, publisher });

    const scenes = await prisma.scene.findMany({
      where: { projectId },
      orderBy: { index: "asc" },
      include: { subClips: { orderBy: { order: "asc" } } },
    });
    expect(scenes.map((s) => s.durationSec)).toEqual([12, 5]);
    const [longScene, shortScene] = scenes as [(typeof scenes)[number], (typeof scenes)[number]];
    expect(longScene.subClips.map((s) => s.imageSource)).toEqual(["SCENE_IMAGE", "SCENE_IMAGE", "FRESH"]);
    expect(shortScene.subClips).toHaveLength(1);
    const freshSubClip = longScene.subClips[2]!;

    // 2. Images: each scene's shared image, plus the fresh sub-clip's own.
    for (const scene of scenes) {
      const jobId = await createJob("SCENE_IMAGE", { sceneId: scene.id });
      const result = await processSceneImage(sceneImagePayloadSchema.parse({ jobId, projectId, sceneId: scene.id }), { prisma, publisher, s3 });
      expect(result.assetId).toBeDefined();
    }
    const freshImageJobId = await createJob("SCENE_IMAGE", { sceneId: longScene.id, subClipId: freshSubClip.id });
    const freshImage = await processSceneImage(
      sceneImagePayloadSchema.parse({ jobId: freshImageJobId, projectId, sceneId: longScene.id, subClipId: freshSubClip.id }),
      { prisma, publisher, s3 },
    );
    expect(freshImage.assetId).toBeDefined();

    // 3. Clips: one VIDEO_CLIP per sub-clip.
    for (const scene of scenes) {
      for (const subClip of scene.subClips) {
        const jobId = await createJob("VIDEO_CLIP", { sceneId: scene.id, subClipId: subClip.id });
        const result = await processVideoClip(
          videoClipPayloadSchema.parse({ jobId, projectId, sceneId: scene.id, subClipId: subClip.id }),
          { prisma, publisher, s3, sleep: noSleep },
        );
        expect(result.skipped).toBe(false);
        expect(result.assetId).toBeDefined();
      }
    }

    // 4. Audio: one TTS per scene.
    for (const scene of scenes) {
      const jobId = await createJob("TTS", { sceneId: scene.id });
      const result = await processTtsFitCheck(ttsFitCheckPayloadSchema.parse({ jobId, projectId, sceneId: scene.id }), { prisma, publisher, s3 });
      expect(result.assetId).toBeDefined();
    }

    const clipAssets = await prisma.asset.findMany({ where: { projectId, kind: "CLIP" } });
    expect(clipAssets).toHaveLength(4);
    const clipSubClipIds = clipAssets.map((a) => a.subClipId);
    expect(clipSubClipIds.every((id) => id !== null)).toBe(true);
    expect(new Set(clipSubClipIds).size).toBe(4);
    expect(new Set(clipSubClipIds)).toEqual(new Set(scenes.flatMap((s) => s.subClips.map((c) => c.id))));

    // 5. EDL: real assembleEdl over the persisted rows, saved to Project.edl.
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const sceneRows = await prisma.scene.findMany({
      where: { projectId },
      orderBy: { index: "asc" },
      include: { subClips: { orderBy: { order: "asc" } } },
    });
    const assetRows = await prisma.asset.findMany({ where: { projectId } });
    const edlScenes: Parameters<typeof assembleEdl>[1] = sceneRows.map((row) => ({
      ...row,
      act: row.act ?? 0,
      shotType: (row.shotType ?? "medium") as Scene["shotType"],
      mood: row.mood ?? "",
    }));
    const edlAssets: Asset[] = assetRows.map((a) => ({
      ...a,
      params: a.params as Asset["params"],
      costUsd: a.costUsd == null ? null : Number(a.costUsd),
    }));
    const { edl } = assembleEdl({ layout: project.layout, language: project.language }, edlScenes, edlAssets);
    await prisma.project.update({ where: { id: projectId }, data: { edl } });

    const video = edl.tracks.video;
    expect(video).toHaveLength(4);
    const expectedClipIds = sceneRows.flatMap((s) => s.subClips.map((c) => c.selectedClipId));
    expect(video.map((v) => v.assetId)).toEqual(expectedClipIds);
    expect(video.map((v) => v.group)).toEqual([`scene-1`, `scene-1`, `scene-1`, `scene-2`]);
    const starts = video.map((v) => v.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    // Same per-entry effective duration as render.ts's rebuildSubtitlesFromScenes.
    const edlTotalSec = video.reduce((sum, v) => sum + (v.out - v.in) / v.speed + (v.freezeTailSec ?? 0), 0);
    // Short narration -> no scene-extend: 12s + 5s.
    expect(Math.abs(edlTotalSec - 17)).toBeLessThanOrEqual(0.2);

    // 6. Render: real ffmpeg, then probe the RENDER asset's bytes.
    const renderJobId = await createJob("RENDER");
    const render = await processRender(renderPayloadSchema.parse({ jobId: renderJobId, projectId }), { prisma, publisher, s3 });
    const renderAsset = await prisma.asset.findUniqueOrThrow({ where: { id: render.assetId } });
    expect(renderAsset.kind).toBe("RENDER");
    const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: renderAsset.storageKey }));
    const probe = await probeVideo(Buffer.from(await object.Body!.transformToByteArray()));

    expect(Math.abs(probe.durationSec - edlTotalSec)).toBeLessThanOrEqual(0.2);
  }, 180_000);
});
