import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@storyreel/db";
import { assembleEdl } from "@storyreel/core";
import type { Asset, Scene } from "@storyreel/core";
import { backfillSubClips } from "../lib/backfillSubClips";

describe("backfillSubClips", () => {
  const userId = randomUUID();
  const projectId = randomUUID();
  const sceneId = randomUUID();
  const clipId = randomUUID();
  const audioId = randomUUID();
  beforeAll(async () => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({ data: { id: projectId, userId, title: "Backfill test", status: "SCENES_READY", layout: "LANDSCAPE", style: "2D", targetSeconds: 5, genre: "test", audience: "test", brief: "test" } });
    await prisma.scene.create({ data: { id: sceneId, projectId, index: 0, act: 1, durationSec: 5, characterSlugs: [], objectSlugs: [], setting: "s", voiceover: "v", imagePrompt: "i", motionPrompt: "move", camera: "slow_push_in", shotType: "wide", imageStatus: "SUCCEEDED", clipStatus: "SUCCEEDED", audioStatus: "SUCCEEDED", selectedClipId: clipId, selectedAudioId: audioId } });
    await prisma.asset.create({ data: { id: clipId, projectId, sceneId, kind: "CLIP", source: "GENERATED", storageKey: "test.mp4", mime: "video/mp4", durationSec: 5, inputHash: "backfill-test", params: {}, version: 1 } });
    await prisma.asset.create({ data: { id: audioId, projectId, sceneId, kind: "AUDIO", source: "GENERATED", storageKey: "test.wav", mime: "audio/wav", durationSec: 4.7, inputHash: "backfill-test-audio", params: {}, version: 1 } });
  });
  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });
  it("creates one row, carries old selection, tags assets, and is idempotent", async () => {
    expect(await backfillSubClips(prisma)).toBe(1);
    const row = await prisma.sceneSubClip.findUniqueOrThrow({ where: { sceneId_order: { sceneId, order: 1 } } });
    expect(row).toMatchObject({ durationSec: 5, motionPrompt: "move", camera: "slow_push_in", imageSource: "SCENE_IMAGE", selectedClipId: clipId, clipStatus: "SUCCEEDED" });
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: clipId } })).subClipId).toBe(row.id);
    expect(await backfillSubClips(prisma)).toBe(0);
    expect(await prisma.sceneSubClip.count({ where: { sceneId } })).toBe(1);
  });

  it("assembles an EDL whose total duration matches the pre-backfill scene duration", async () => {
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId }, include: { subClips: true } });
    const assetRows = await prisma.asset.findMany({ where: { projectId } });
    const assets: Parameters<typeof assembleEdl>[2] = assetRows.map((a) => ({
      ...a,
      params: a.params as Asset["params"],
      costUsd: a.costUsd == null ? null : Number(a.costUsd),
    }));
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const { edl } = assembleEdl(
      project,
      [{ ...scene, act: scene.act ?? 1, shotType: (scene.shotType ?? "wide") as Scene["shotType"], mood: scene.mood ?? "" }],
      assets,
    );
    const totalDurationSec = edl.tracks.video.reduce(
      (sum, clip) => sum + ((clip.out - clip.in) / clip.speed + (clip.freezeTailSec ?? 0)),
      0,
    );
    // The scene's own pre-backfill durationSec (set in beforeAll) -- the
    // backfilled sub-clip carries the exact same value, so the assembled EDL
    // covers the same total duration as before Task 1 ever ran.
    expect(totalDurationSec).toBeCloseTo(5, 5);
  });
});
