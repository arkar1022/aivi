import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { assembleEdl, probeVideo, renderKenBurns } from "@storyreel/core";
import type { Scene, Asset, EdlVideoClip } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { rebuildSubtitlesFromScenes, renderPayloadSchema, processRender } from "./render";

const execFileAsync = promisify(execFile);
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as videoClip.test.ts.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// An 8x8 solid-color PNG, base64-encoded -- same fixture bytes as
// videoClip.test.ts/sceneImage.test.ts, used as `renderKenBurns`'s input to
// build a real, ffprobe-decodable MP4 (no network, no mocking).
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

const CLIP_DURATION_SEC = 3;
const AUDIO_DURATION_SEC = 2;

/** Real small WAV built via the local ffmpeg binary's `sine` lavfi source -- same technique renderEdl.test.ts uses for its own tone fixtures. */
async function generateToneWav(durationSec: number): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-render-fixture-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const outputPath = join(dir, "tone.wav");
  try {
    await execFileAsync("ffmpeg", [
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:duration=${durationSec}`,
      "-ar",
      "44100",
      outputPath,
    ]);
    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("processRender", () => {
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();

  let userId: string;
  let projectId: string;
  let sceneId: string;
  let clipAssetId: string;
  let audioAssetId: string;
  let clipBytes: Buffer;
  let audioBytes: Buffer;

  beforeAll(async () => {
    [clipBytes, audioBytes] = await Promise.all([
      renderKenBurns(FIXTURE_PNG, { durationSec: CLIP_DURATION_SEC, width: 64, height: 64 }),
      generateToneWav(AUDIO_DURATION_SEC),
    ]);

    userId = randomUUID();
    projectId = randomUUID();
    sceneId = randomUUID();
    clipAssetId = randomUUID();
    audioAssetId = randomUUID();

    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 3 render integration test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    await prisma.scene.create({
      data: {
        id: sceneId,
        projectId,
        index: 0,
        durationSec: CLIP_DURATION_SEC,
        characterSlugs: [],
        setting: "a village square",
        voiceover: "Once upon a time.",
        imagePrompt: "p",
        motionPrompt: "m",
        shotType: "wide",
        mood: "neutral",
        imageStatus: "SUCCEEDED",
        clipStatus: "SUCCEEDED",
        audioStatus: "SUCCEEDED",
      },
    });

    const clipKey = `projects/${projectId}/scenes/${sceneId}/clip.mp4`;
    const audioKey = `projects/${projectId}/scenes/${sceneId}/audio.wav`;
    await putObject(clipKey, clipBytes, "video/mp4", { client: s3 });
    await putObject(audioKey, audioBytes, "audio/wav", { client: s3 });

    await prisma.asset.create({
      data: {
        id: clipAssetId,
        projectId,
        sceneId,
        kind: "CLIP",
        source: "GENERATED",
        storageKey: clipKey,
        mime: "video/mp4",
        durationSec: CLIP_DURATION_SEC,
        inputHash: "hash-clip",
        params: {},
        version: 1,
      },
    });
    await prisma.asset.create({
      data: {
        id: audioAssetId,
        projectId,
        sceneId,
        kind: "AUDIO",
        source: "GENERATED",
        storageKey: audioKey,
        mime: "audio/wav",
        durationSec: AUDIO_DURATION_SEC,
        inputHash: "hash-audio",
        params: {},
        version: 1,
      },
    });

    await prisma.scene.update({
      where: { id: sceneId },
      data: { selectedClipId: clipAssetId, selectedAudioId: audioAssetId },
    });
    // Task 8's assembleEdl emits one video entry per sub-clip, so a scene
    // needs at least one SceneSubClip carrying its selected clip.
    await prisma.sceneSubClip.create({
      data: {
        id: randomUUID(),
        sceneId,
        order: 1,
        durationSec: CLIP_DURATION_SEC,
        motionPrompt: "m",
        camera: "static",
        imageSource: "SCENE_IMAGE",
        clipStatus: "SUCCEEDED",
        selectedClipId: clipAssetId,
      },
    });

    // Real `assembleEdl` against the seeded rows (same mapping shape
    // `edl/assemble/route.test.ts` uses for its own expected-output
    // computation) -- persisted onto `Project.edl` so `processRender` reads
    // a real, previously-assembled EDL off the Prisma row, same as the
    // route would leave it.
    const sceneRow = await prisma.scene.findUniqueOrThrow({
      where: { id: sceneId },
      include: { subClips: { orderBy: { order: "asc" } } },
    });
    const assetRows = await prisma.asset.findMany({ where: { projectId } });

    const scenes: Parameters<typeof assembleEdl>[1] = [
      {
        ...sceneRow,
        act: sceneRow.act ?? 0,
        shotType: (sceneRow.shotType ?? "medium") as Scene["shotType"],
        mood: sceneRow.mood ?? "",
      },
    ];
    const assets: Asset[] = assetRows.map((a) => ({
      ...a,
      params: a.params as Asset["params"],
      costUsd: a.costUsd == null ? null : Number(a.costUsd),
    }));

    const { edl } = assembleEdl({ layout: "LANDSCAPE" }, scenes, assets);
    await prisma.project.update({ where: { id: projectId }, data: { edl } });
  }, 30_000);

  afterAll(async () => {
    await prisma.jobEvent.deleteMany({ where: { job: { projectId } } });
    await prisma.job.deleteMany({ where: { projectId } });
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  it("renders the project's EDL, persists a fetchable RENDER Asset, and appends a RENDER_READY JobEvent", async () => {
    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId,
        type: "RENDER",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `RENDER:${jobId}`,
      },
    });
    const payload = renderPayloadSchema.parse({ jobId, projectId });

    const result = await processRender(payload, { prisma, publisher, s3 });

    expect(result.assetId).toBeDefined();

    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId } });
    expect(asset.kind).toBe("RENDER");
    expect(asset.mime).toBe("video/mp4");
    expect(asset.sceneId).toBeNull();

    const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
    const bytes = Buffer.from(await object.Body!.transformToByteArray());
    expect(bytes.length).toBeGreaterThan(0);

    const probe = await probeVideo(bytes);
    expect(probe.width).toBeGreaterThan(0);
    expect(probe.height).toBeGreaterThan(0);
    expect(probe.durationSec).toBeGreaterThan(0);

    const events = await prisma.jobEvent.findMany({ where: { jobId } });
    const messages = events.map((e) => e.message);
    expect(messages).toContain("RENDER_READY");
    expect(messages).toContain("SUCCEEDED");

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(jobRow.status).toBe("SUCCEEDED");
    expect(jobRow.startedAt).toBeInstanceOf(Date);
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
  }, 60_000);

  it("renders an older grouped (v4) EDL saved with an empty subtitle track, rebuilding captions from scene narration", async () => {
    const original = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const legacyEdl = {
      ...(original.edl as object),
      tracks: {
        ...(original.edl as { tracks: object }).tracks,
        video: [
          { id: "v-scene-0-1", group: "scene-0", assetId: clipAssetId, start: 0, in: 0, out: CLIP_DURATION_SEC, speed: 1 },
          { id: "v-scene-0-2", group: "scene-0", assetId: clipAssetId, start: CLIP_DURATION_SEC, in: 0, out: CLIP_DURATION_SEC, speed: 1 },
        ],
        subtitle: [],
      },
    };
    await prisma.project.update({ where: { id: projectId }, data: { edl: legacyEdl } });

    const jobId = randomUUID();
    await prisma.job.create({
      data: { id: jobId, projectId, type: "RENDER", status: "QUEUED", maxAttempts: 4, idempotencyKey: `RENDER:${jobId}` },
    });
    try {
      const result = await processRender(renderPayloadSchema.parse({ jobId, projectId }), { prisma, publisher, s3 });
      const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId } });
      const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
      const probe = await probeVideo(Buffer.from(await object.Body!.transformToByteArray()));
      expect(probe.durationSec).toBeGreaterThan(CLIP_DURATION_SEC);
    } finally {
      await prisma.project.update({ where: { id: projectId }, data: { edl: original.edl as object } });
    }
  }, 60_000);

  // M8 Hardening fix-track-end finding 3: render.ts must pass errorCode to
  // updateJobStatus on failure, same as the other 6 (non-zip) processors --
  // a project with no `Project.edl` set fails `edlSchema.parse` before any
  // render work starts, a real, deterministic failure (no mocking).
  it("sets Job.errorCode (not just errorMessage) on FAILED", async () => {
    const failProjectId = randomUUID();
    await prisma.project.create({
      data: {
        id: failProjectId,
        userId,
        title: "Task 7 fix render errorCode test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId: failProjectId,
        type: "RENDER",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `RENDER:${jobId}`,
      },
    });
    const payload = renderPayloadSchema.parse({ jobId, projectId: failProjectId });

    try {
      await expect(processRender(payload, { prisma, publisher, s3 })).rejects.toThrow();

      const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
      expect(jobRow.status).toBe("FAILED");
      expect(jobRow.errorCode).toBe("UNKNOWN");
      expect(jobRow.errorMessage).toBeTruthy();
    } finally {
      await prisma.jobEvent.deleteMany({ where: { job: { projectId: failProjectId } } });
      await prisma.job.deleteMany({ where: { projectId: failProjectId } });
      await prisma.project.deleteMany({ where: { id: failProjectId } });
    }
  }, 30_000);
});

describe("rebuildSubtitlesFromScenes", () => {
  const clip = (id: string, start: number, out: number, extra: Partial<EdlVideoClip> = {}): EdlVideoClip => ({
    id,
    assetId: `asset-${id}`,
    start,
    in: 0,
    out,
    speed: 1,
    ...extra,
  });

  it("v4 EDL: one cue per scene group, spanning every sub-clip of the group", () => {
    const video = [
      clip("v-scene-0-1", 0, 2, { group: "scene-0" }),
      clip("v-scene-0-2", 2, 3, { group: "scene-0", freezeTailSec: 0.5 }),
      clip("v-scene-1-1", 5.5, 4, { group: "scene-1" }),
    ];
    const cues = rebuildSubtitlesFromScenes(video, [
      { index: 0, voiceover: "First scene." },
      { index: 1, voiceover: "Second scene." },
    ]);
    expect(cues).toEqual([
      { id: "s-scene-0", start: 0, end: 5.5, text: "First scene.", style: "default" },
      { id: "s-scene-1", start: 5.5, end: 9.5, text: "Second scene.", style: "default" },
    ]);
  });

  it("v4 EDL: a grouped 2-sub-clip scene followed by an ungrouped entry keeps scene 2 unaffected", () => {
    const video = [
      clip("a", 0, 2, { group: "scene-0", speed: 0.8 }),
      clip("b", 2.5, 2, { group: "scene-0", speed: 0.8 }),
      clip("c", 5, 3),
    ];
    const cues = rebuildSubtitlesFromScenes(video, [
      { index: 0, voiceover: "One." },
      { index: 1, voiceover: "Two." },
    ]);
    expect(cues.map((c) => [c.start, c.end])).toEqual([
      [0, 5],
      [5, 8],
    ]);
  });

  it("v4 EDL: a scene skipped at assembly gets no cue and does not shift later scenes", () => {
    const video = [
      clip("v-scene-1-1", 0, 4, { group: "scene-1" }),
      clip("v-scene-3-1", 4, 3, { group: "scene-3" }),
      clip("v-scene-3-2", 7, 2, { group: "scene-3" }),
    ];
    const cues = rebuildSubtitlesFromScenes(video, [
      { index: 1, voiceover: "Scene one." },
      { index: 2, voiceover: "Scene two." },
      { index: 3, voiceover: "Scene three." },
    ]);
    expect(cues).toEqual([
      { id: "s-scene-1", start: 0, end: 4, text: "Scene one.", style: "default" },
      { id: "s-scene-3", start: 4, end: 9, text: "Scene three.", style: "default" },
    ]);
  });

  it("v3 EDL (no group): every video entry is its own scene, 1:1 by order", () => {
    const video = [clip("v1", 0, 2), clip("v2", 2, 3, { speed: 0.5 }), clip("v3", 8, 1)];
    const cues = rebuildSubtitlesFromScenes(video, [
      { index: 0, voiceover: "A." },
      { index: 1, voiceover: "  " },
      { index: 2, voiceover: "C." },
    ]);
    expect(cues).toEqual([
      { id: "s-scene-0", start: 0, end: 2, text: "A.", style: "default" },
      { id: "s-scene-2", start: 8, end: 9, text: "C.", style: "default" },
    ]);
  });
});
