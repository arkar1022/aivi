import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import yauzl from "yauzl";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { renderKenBurns } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { createConnection } from "../queues";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject, s3Bucket } from "../lib/s3";
import { zipPayloadSchema, processZip } from "./zip";

const execFileAsync = promisify(execFile);
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as render.test.ts/videoClip.test.ts.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// An 8x8 solid-color PNG, base64-encoded -- same fixture bytes as
// render.test.ts/videoClip.test.ts/sceneImage.test.ts.
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

/** Real small WAV via the local ffmpeg binary's `sine` lavfi source -- same technique render.test.ts uses for its own tone fixtures. */
async function generateToneWav(durationSec: number): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-zip-fixture-${randomUUID()}`);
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

/** Opens a real ZIP buffer (archiver's own output) with `yauzl` (dev-only, test-reading library) and returns every non-directory entry's name -> content. */
async function readZipEntries(buffer: Buffer): Promise<Map<string, Buffer>> {
  const zipfile = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zf) => {
      if (err || !zf) reject(err ?? new Error("yauzl: no zipfile"));
      else resolve(zf);
    });
  });

  const entries = new Map<string, Buffer>();
  await new Promise<void>((resolve, reject) => {
    zipfile.on("entry", (entry: yauzl.Entry) => {
      if (/\/$/.test(entry.fileName)) {
        zipfile.readEntry();
        return;
      }
      zipfile.openReadStream(entry, (err, readStream) => {
        if (err || !readStream) {
          reject(err ?? new Error("yauzl: no read stream"));
          return;
        }
        const chunks: Buffer[] = [];
        readStream.on("data", (c: Buffer) => chunks.push(c));
        readStream.on("end", () => {
          entries.set(entry.fileName, Buffer.concat(chunks));
          zipfile.readEntry();
        });
        readStream.on("error", reject);
      });
    });
    zipfile.on("end", () => resolve());
    zipfile.on("error", reject);
    zipfile.readEntry();
  });

  return entries;
}

describe("processZip", () => {
  const connection = createConnection(REDIS_URL);
  const publisher = new RedisPublisher(connection);
  const s3 = createS3Client();

  let userId: string;
  let projectAId: string; // 2 scenes, 1 character, 1 reference image, no render
  let projectBId: string; // same shape plus an Asset(kind=RENDER)
  let projectNoRenderSiblingId: string; // a second project with no render, for the absence assertion

  let entriesA: Map<string, Buffer>;
  let entriesB: Map<string, Buffer>;
  let entriesNoRenderSibling: Map<string, Buffer>;
  let projectCId: string; // 1 scene split into 2 sub-clips (sub-clip 2 has a FRESH image)
  let entriesC: Map<string, Buffer>;
  let jobIdA: string;

  async function seedMinimalProject(opts: { withRender: boolean }): Promise<string> {
    const projectId = randomUUID();
    const sceneId = randomUUID();

    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 4 ZIP integration test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 10,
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
        durationSec: 2,
        characterSlugs: [],
        setting: "a village square",
        voiceover: "Once upon a time.",
        imagePrompt: "p",
        motionPrompt: "m",
        shotType: "wide",
        mood: "neutral",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });

    if (opts.withRender) {
      const renderKey = `projects/${projectId}/renders/${randomUUID()}.mp4`;
      await putObject(renderKey, Buffer.from("fake-final-render-bytes"), "video/mp4", { client: s3 });
      await prisma.asset.create({
        data: {
          id: randomUUID(),
          projectId,
          sceneId: null,
          kind: "RENDER",
          source: "GENERATED",
          storageKey: renderKey,
          mime: "video/mp4",
          inputHash: "render-hash",
          params: {},
          version: 1,
        },
      });
    }

    return projectId;
  }

  beforeAll(async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });

    const [clipBytes, audioBytes] = await Promise.all([
      renderKenBurns(FIXTURE_PNG, { durationSec: 1, width: 32, height: 32 }),
      generateToneWav(1),
    ]);

    // --- Project A: the full scenario (2 scenes, 1 character, 1 reference, no render) ---
    projectAId = randomUUID();
    const scene1Id = randomUUID();
    const scene2Id = randomUUID();
    const characterId = randomUUID();

    await prisma.project.create({
      data: {
        id: projectAId,
        userId,
        title: "Task 4 ZIP integration test project A",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 20,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
        story: {
          title: "ပုံပြင်",
          title_en: "The Tale",
          logline: "A short tale.",
          synopsis: "A village learns a lesson.",
          style_block: "2D cartoon, warm colors.",
          characters: [],
          settings: [],
          acts: [],
        },
      },
    });

    await prisma.scene.create({
      data: {
        id: scene1Id,
        projectId: projectAId,
        index: 0,
        durationSec: 2,
        characterSlugs: ["c1"],
        setting: "a village square",
        voiceover: "Once upon a time there was a village.",
        imagePrompt: "A village square at dawn",
        motionPrompt: "Slow pan across the square",
        camera: "pan_left",
        shotType: "wide",
        mood: "calm",
        imageStatus: "SUCCEEDED",
        clipStatus: "SUCCEEDED",
        audioStatus: "SUCCEEDED",
      },
    });
    await prisma.scene.create({
      data: {
        id: scene2Id,
        projectId: projectAId,
        index: 1,
        durationSec: 2,
        characterSlugs: ["c1"],
        setting: "a village square",
        voiceover: "A traveler arrived with news.",
        imagePrompt: "A traveler at the village gate",
        motionPrompt: "Slow push in on the traveler",
        shotType: "medium",
        mood: "curious",
        imageStatus: "SUCCEEDED",
        clipStatus: "SUCCEEDED",
        audioStatus: "SUCCEEDED",
      },
    });

    await prisma.character.create({
      data: {
        id: characterId,
        projectId: projectAId,
        slug: "c1",
        name: "Nilar",
        nameEn: "Nilar",
        role: "protagonist",
        description: "A curious villager.",
        imagePrompt: "A young villager in traditional dress",
        visualAnchor: "red headscarf",
        order: 0,
      },
    });

    const characterImageKey = `projects/${projectAId}/characters/${characterId}/locked.png`;
    await putObject(characterImageKey, FIXTURE_PNG, "image/png", { client: s3 });
    const characterAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: characterAssetId,
        projectId: projectAId,
        characterId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        storageKey: characterImageKey,
        mime: "image/png",
        inputHash: "character-hash",
        params: {},
        version: 1,
      },
    });
    await prisma.character.update({ where: { id: characterId }, data: { lockedAssetId: characterAssetId } });

    const refImageId = randomUUID();
    const refImageKey = `projects/${projectAId}/references/${refImageId}.png`;
    await putObject(refImageKey, FIXTURE_PNG, "image/png", { client: s3 });
    await prisma.referenceImage.create({
      data: {
        id: refImageId,
        projectId: projectAId,
        storageKey: refImageKey,
        tag: "STYLE",
        width: 8,
        height: 8,
      },
    });

    // Per-scene image/clip/audio/subtitle assets, for both scenes.
    for (const [i, sceneId] of [scene1Id, scene2Id].entries()) {
      const imageKey = `projects/${projectAId}/scenes/${sceneId}/image.png`;
      const clipKey = `projects/${projectAId}/scenes/${sceneId}/clip.mp4`;
      const audioKey = `projects/${projectAId}/scenes/${sceneId}/audio.wav`;
      const srtKey = `projects/${projectAId}/scenes/${sceneId}/subtitle.srt`;

      await putObject(imageKey, FIXTURE_PNG, "image/png", { client: s3 });
      await putObject(clipKey, clipBytes, "video/mp4", { client: s3 });
      await putObject(audioKey, audioBytes, "audio/wav", { client: s3 });
      const startSec = i * 2;
      const endSec = startSec + 1;
      const pad = (n: number) => String(n).padStart(2, "0");
      const srtContent = `001\n00:00:${pad(startSec)},000 --> 00:00:${pad(endSec)},000\nScene ${i + 1} subtitle text\n`;
      await putObject(srtKey, Buffer.from(srtContent, "utf-8"), "application/x-subrip", { client: s3 });

      const imageAssetId = randomUUID();
      const clipAssetId = randomUUID();
      const audioAssetId = randomUUID();

      await prisma.asset.create({
        data: {
          id: imageAssetId,
          projectId: projectAId,
          sceneId,
          kind: "SCENE_IMAGE",
          source: "GENERATED",
          storageKey: imageKey,
          mime: "image/png",
          inputHash: `image-hash-${i}`,
          params: {},
          version: 1,
        },
      });
      await prisma.asset.create({
        data: {
          id: clipAssetId,
          projectId: projectAId,
          sceneId,
          kind: "CLIP",
          source: "GENERATED",
          storageKey: clipKey,
          mime: "video/mp4",
          durationSec: 1,
          inputHash: `clip-hash-${i}`,
          params: {},
          version: 1,
        },
      });
      await prisma.asset.create({
        data: {
          id: audioAssetId,
          projectId: projectAId,
          sceneId,
          kind: "AUDIO",
          source: "GENERATED",
          storageKey: audioKey,
          mime: "audio/wav",
          durationSec: 1,
          inputHash: `audio-hash-${i}`,
          params: {},
          version: 1,
        },
      });
      await prisma.asset.create({
        data: {
          id: randomUUID(),
          projectId: projectAId,
          sceneId,
          kind: "SUBTITLE",
          source: "GENERATED",
          storageKey: srtKey,
          mime: "application/x-subrip",
          inputHash: `audio-hash-${i}`,
          params: {},
          version: 1,
        },
      });

      await prisma.scene.update({
        where: { id: sceneId },
        data: { selectedImageId: imageAssetId, selectedClipId: clipAssetId, selectedAudioId: audioAssetId },
      });
      await prisma.sceneSubClip.create({
        data: {
          id: randomUUID(),
          sceneId,
          order: 1,
          durationSec: 2,
          motionPrompt: "m",
          camera: "static",
          imageSource: "SCENE_IMAGE",
          clipStatus: "SUCCEEDED",
          selectedClipId: clipAssetId,
        },
      });
    }

    // --- Project C: one scene split into 2 sub-clips (shared image + FRESH image) ---
    projectCId = randomUUID();
    const sceneCId = randomUUID();
    const subClipC1Id = randomUUID();
    const subClipC2Id = randomUUID();
    await prisma.project.create({
      data: {
        id: projectCId,
        userId,
        title: "Task 12 ZIP sub-clip test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 10,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });
    await prisma.scene.create({
      data: {
        id: sceneCId,
        projectId: projectCId,
        index: 0,
        durationSec: 4,
        characterSlugs: [],
        setting: "a village square",
        voiceover: "Two shots, one line.",
        imagePrompt: "p",
        motionPrompt: "m",
        shotType: "wide",
        mood: "neutral",
        imageStatus: "SUCCEEDED",
        clipStatus: "SUCCEEDED",
        audioStatus: "SUCCEEDED",
      },
    });
    const seedAsset = async (kind: "SCENE_IMAGE" | "CLIP", subClipId: string | null, body: Buffer | string) => {
      const id = randomUUID();
      const mime = kind === "CLIP" ? "video/mp4" : "image/png";
      const key = `projects/${projectCId}/scenes/${sceneCId}/${id}.${kind === "CLIP" ? "mp4" : "png"}`;
      await putObject(key, Buffer.from(body), mime, { client: s3 });
      await prisma.asset.create({
        data: {
          id,
          projectId: projectCId,
          sceneId: sceneCId,
          subClipId,
          kind,
          source: "GENERATED",
          storageKey: key,
          mime,
          durationSec: kind === "CLIP" ? 2 : null,
          inputHash: `hash-${id}`,
          params: {},
          version: 1,
        },
      });
      return id;
    };
    const sharedImageId = await seedAsset("SCENE_IMAGE", null, "shared-scene-image");
    const clip1Id = await seedAsset("CLIP", subClipC1Id, "sub-clip-1-clip");
    const clip2Id = await seedAsset("CLIP", subClipC2Id, "sub-clip-2-clip");
    const freshImageId = await seedAsset("SCENE_IMAGE", subClipC2Id, "sub-clip-2-fresh-image");
    await prisma.scene.update({ where: { id: sceneCId }, data: { selectedImageId: sharedImageId } });
    await prisma.sceneSubClip.createMany({
      data: [
        {
          id: subClipC1Id,
          sceneId: sceneCId,
          order: 1,
          durationSec: 2,
          motionPrompt: "m1",
          camera: "pan_left",
          imageSource: "SCENE_IMAGE",
          clipStatus: "SUCCEEDED",
          selectedClipId: clip1Id,
        },
        {
          id: subClipC2Id,
          sceneId: sceneCId,
          order: 2,
          durationSec: 2,
          motionPrompt: "m2",
          camera: "push_in",
          imageSource: "FRESH",
          imagePrompt: "fresh",
          imageStatus: "SUCCEEDED",
          selectedImageId: freshImageId,
          clipStatus: "SUCCEEDED",
          selectedClipId: clip2Id,
        },
      ],
    });

    // --- Project B: same minimal shape plus a RENDER asset ---
    projectBId = await seedMinimalProject({ withRender: true });
    // --- A sibling project with no render, for the absence assertion ---
    projectNoRenderSiblingId = await seedMinimalProject({ withRender: false });

    async function runZip(projectId: string): Promise<{ entries: Map<string, Buffer>; jobId: string }> {
      const jobId = randomUUID();
      await prisma.job.create({
        data: { id: jobId, projectId, type: "ZIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `ZIP:${jobId}` },
      });
      const payload = zipPayloadSchema.parse({ jobId, projectId });
      const result = await processZip(payload, { prisma, publisher, s3 });

      const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId } });
      const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
      const zipBytes = Buffer.from(await object.Body!.transformToByteArray());
      return { entries: await readZipEntries(zipBytes), jobId };
    }

    const runA = await runZip(projectAId);
    entriesA = runA.entries;
    jobIdA = runA.jobId;
    entriesB = (await runZip(projectBId)).entries;
    entriesNoRenderSibling = (await runZip(projectNoRenderSiblingId)).entries;
    entriesC = (await runZip(projectCId)).entries;
  }, 60_000);

  afterAll(async () => {
    const projectIds = [projectAId, projectBId, projectNoRenderSiblingId, projectCId];
    await prisma.jobEvent.deleteMany({ where: { job: { projectId: { in: projectIds } } } });
    await prisma.job.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.asset.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.referenceImage.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.character.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.scene.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    connection.disconnect();
  });

  /**
   * ARCHITECTURE.md §10's documented layout nests every entry under one
   * top-level `{project-slug}/` directory, not at the archive root. Finds
   * the single top-level directory name present in a project's entries
   * (every entry must share it) rather than hardcoding the slug, since the
   * slug is derived from the project's title + a short id suffix.
   */
  function topLevelDir(entries: Map<string, Buffer>): string {
    const names = Array.from(entries.keys());
    expect(names.length).toBeGreaterThan(0);
    const dirs = new Set(names.map((n) => n.split("/")[0]));
    expect(dirs.size).toBe(1);
    return Array.from(dirs)[0]!;
  }

  it("persists a fetchable Asset(kind=ZIP) whose bytes form a valid ZIP with manifest.json, scenes/, characters/, references/ nested under one top-level project-slug directory", async () => {
    const prefix = topLevelDir(entriesA);
    expect(prefix.length).toBeGreaterThan(0);

    expect(entriesA.has(`${prefix}/manifest.json`)).toBe(true);
    const manifest = JSON.parse(entriesA.get(`${prefix}/manifest.json`)!.toString("utf-8"));
    expect(manifest.project.title).toContain("Task 4 ZIP integration test project A");
    expect(manifest.scenes.length).toBe(2);
    expect(typeof manifest.assets).toBe("object");

    expect(entriesA.has(`${prefix}/story/story.json`)).toBe(true);
    expect(entriesA.has(`${prefix}/story/script_my.txt`)).toBe(true);
    expect(entriesA.has(`${prefix}/story/script_en_prompts.txt`)).toBe(true);

    for (const dir of ["scenes/001", "scenes/002"]) {
      expect(entriesA.has(`${prefix}/${dir}/image.png`)).toBe(true);
      expect(entriesA.has(`${prefix}/${dir}/clip-1.mp4`)).toBe(true);
      expect(entriesA.has(`${prefix}/${dir}/voice.wav`)).toBe(true);
      expect(entriesA.has(`${prefix}/${dir}/prompts.json`)).toBe(true);
    }

    const someCharacterPath = Array.from(entriesA.keys()).find((k) => k.startsWith(`${prefix}/characters/`));
    expect(someCharacterPath).toBeDefined();
    const someReferencePath = Array.from(entriesA.keys()).find((k) => k.startsWith(`${prefix}/references/`));
    expect(someReferencePath).toBeDefined();

    const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobIdA } });
    expect(jobRow.status).toBe("SUCCEEDED");
    expect(jobRow.startedAt).toBeInstanceOf(Date);
    expect(jobRow.finishedAt).toBeInstanceOf(Date);
  });

  it("includes render/final.mp4 only for a project with an Asset(kind=RENDER), and picks the latest RENDER by version when more than one exists", async () => {
    const prefixB = topLevelDir(entriesB);
    expect(entriesB.has(`${prefixB}/render/final.mp4`)).toBe(true);
    expect(entriesNoRenderSibling.has(`${topLevelDir(entriesNoRenderSibling)}/render/final.mp4`)).toBe(false);
    expect(entriesA.has(`${topLevelDir(entriesA)}/render/final.mp4`)).toBe(false);

    // Re-render projectB (a second, newer RENDER asset at version 2) and
    // confirm the ZIP embeds the NEW bytes, not the stale version-1 render.
    const newRenderKey = `projects/${projectBId}/renders/${randomUUID()}.mp4`;
    await putObject(newRenderKey, Buffer.from("newer-final-render-bytes"), "video/mp4", { client: s3 });
    await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId: projectBId,
        sceneId: null,
        kind: "RENDER",
        source: "GENERATED",
        storageKey: newRenderKey,
        mime: "video/mp4",
        inputHash: "render-hash-2",
        params: {},
        version: 2,
      },
    });

    const jobId = randomUUID();
    await prisma.job.create({
      data: { id: jobId, projectId: projectBId, type: "ZIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `ZIP:${jobId}` },
    });
    const payload = zipPayloadSchema.parse({ jobId, projectId: projectBId });
    const result = await processZip(payload, { prisma, publisher, s3 });
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: result.assetId } });
    const object = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: asset.storageKey }));
    const zipBytes = Buffer.from(await object.Body!.transformToByteArray());
    const entriesBLatest = await readZipEntries(zipBytes);

    const prefix = topLevelDir(entriesBLatest);
    expect(entriesBLatest.get(`${prefix}/render/final.mp4`)!.toString("utf-8")).toBe("newer-final-render-bytes");
  });

  it("builds a minimally-valid subtitles/full.ass (Script Info / V4+ Styles / Events sections)", async () => {
    const prefix = topLevelDir(entriesA);
    expect(entriesA.has(`${prefix}/subtitles/full.ass`)).toBe(true);
    const ass = entriesA.get(`${prefix}/subtitles/full.ass`)!.toString("utf-8");
    expect(ass.startsWith("[Script Info]")).toBe(true);
    expect(ass).toContain("[V4+ Styles]");
    expect(ass).toContain("[Events]");
    expect(ass).toContain("Dialogue:");

    expect(entriesA.has(`${prefix}/subtitles/full.srt`)).toBe(true);
    const srt = entriesA.get(`${prefix}/subtitles/full.srt`)!.toString("utf-8");
    expect(srt).toContain("Scene 1 subtitle text");
    expect(srt).toContain("Scene 2 subtitle text");
  });

  it("writes clip-<order> per sub-clip, image-<order> only for a FRESH sub-clip, and lists sub-clips in the manifest", () => {
    const prefix = topLevelDir(entriesC);
    const dir = `${prefix}/scenes/001`;
    expect(entriesC.get(`${dir}/clip-1.mp4`)?.toString("utf-8")).toBe("sub-clip-1-clip");
    expect(entriesC.get(`${dir}/clip-2.mp4`)?.toString("utf-8")).toBe("sub-clip-2-clip");
    expect(entriesC.has(`${dir}/clip.mp4`)).toBe(false);
    expect(entriesC.get(`${dir}/image-2.png`)?.toString("utf-8")).toBe("sub-clip-2-fresh-image");
    expect(entriesC.has(`${dir}/image-1.png`)).toBe(false);
    // The scene's shared image is the subClipId=null one, never the fresh sub-clip image.
    expect(entriesC.get(`${dir}/image.png`)?.toString("utf-8")).toBe("shared-scene-image");

    const manifest = JSON.parse(entriesC.get(`${prefix}/manifest.json`)!.toString("utf-8"));
    expect(manifest.scenes[0].subClips).toEqual([
      { order: 1, durationSec: 2, camera: "pan_left", imageSource: "SCENE_IMAGE", clipFile: "scenes/001/clip-1.mp4" },
      {
        order: 2,
        durationSec: 2,
        camera: "push_in",
        imageSource: "FRESH",
        clipFile: "scenes/001/clip-2.mp4",
        imageFile: "scenes/001/image-2.png",
      },
    ]);

    // Motion and camera come from each sub-clip, never the deprecated Scene columns.
    const prompts = JSON.parse(entriesC.get(`${dir}/prompts.json`)!.toString("utf-8"));
    expect(prompts).not.toHaveProperty("motionPrompt");
    expect(prompts).not.toHaveProperty("camera");
    expect(prompts.subClips).toEqual([
      { order: 1, motionPrompt: "m1", camera: "pan_left", imageSource: "SCENE_IMAGE" },
      { order: 2, motionPrompt: "m2", camera: "push_in", imageSource: "FRESH" },
    ]);
    const scriptEn = entriesC.get(`${prefix}/story/script_en_prompts.txt`)!.toString("utf-8");
    expect(scriptEn).toContain("Sub-clip 1: m1 (pan_left)\nSub-clip 2: m2 (push_in)\n");
    expect(scriptEn).not.toContain("Motion:");
  });

  // M8 Hardening fix-track-end finding 3: zip.ts must pass errorCode to
  // updateJobStatus on failure, same as the other 6 (non-render) processors
  // -- a scene whose `selectedClipId` Asset row points at a storageKey that
  // was never uploaded to S3 makes `fetchAssetBytes` fail deterministically
  // partway through the real archive build (no mocking).
  it("sets Job.errorCode (not just errorMessage) on FAILED", async () => {
    const failProjectId = randomUUID();
    const failSceneId = randomUUID();
    const brokenClipAssetId = randomUUID();

    await prisma.project.create({
      data: {
        id: failProjectId,
        userId,
        title: "Task 7 fix zip errorCode test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 10,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });
    await prisma.scene.create({
      data: {
        id: failSceneId,
        projectId: failProjectId,
        index: 0,
        durationSec: 2,
        characterSlugs: [],
        setting: "a village square",
        voiceover: "Once upon a time.",
        imagePrompt: "p",
        motionPrompt: "m",
        shotType: "wide",
        mood: "neutral",
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
        selectedClipId: brokenClipAssetId,
      },
    });
    await prisma.asset.create({
      data: {
        id: brokenClipAssetId,
        projectId: failProjectId,
        sceneId: failSceneId,
        kind: "CLIP",
        source: "GENERATED",
        storageKey: `projects/${failProjectId}/scenes/${failSceneId}/never-uploaded.mp4`,
        mime: "video/mp4",
        durationSec: 2,
        inputHash: "broken-clip-hash",
        params: {},
        version: 1,
      },
    });
    await prisma.sceneSubClip.create({
      data: {
        id: randomUUID(),
        sceneId: failSceneId,
        order: 1,
        durationSec: 2,
        motionPrompt: "m",
        camera: "static",
        imageSource: "SCENE_IMAGE",
        clipStatus: "PENDING",
        selectedClipId: brokenClipAssetId,
      },
    });

    const jobId = randomUUID();
    await prisma.job.create({
      data: {
        id: jobId,
        projectId: failProjectId,
        type: "ZIP",
        status: "QUEUED",
        maxAttempts: 4,
        idempotencyKey: `ZIP:${jobId}`,
      },
    });
    const payload = zipPayloadSchema.parse({ jobId, projectId: failProjectId });

    try {
      await expect(processZip(payload, { prisma, publisher, s3 })).rejects.toThrow();

      const jobRow = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
      expect(jobRow.status).toBe("FAILED");
      expect(jobRow.errorCode).toBe("UNKNOWN");
      expect(jobRow.errorMessage).toBeTruthy();
    } finally {
      await prisma.jobEvent.deleteMany({ where: { job: { projectId: failProjectId } } });
      await prisma.job.deleteMany({ where: { projectId: failProjectId } });
      await prisma.asset.deleteMany({ where: { projectId: failProjectId } });
      await prisma.scene.deleteMany({ where: { projectId: failProjectId } });
      await prisma.project.deleteMany({ where: { id: failProjectId } });
    }
  }, 30_000);
});
