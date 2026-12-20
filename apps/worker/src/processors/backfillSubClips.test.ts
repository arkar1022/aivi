import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@storyreel/db";
import { backfillSubClips } from "../lib/backfillSubClips";

describe("backfillSubClips", () => {
  const userId = randomUUID();
  const projectId = randomUUID();
  const sceneId = randomUUID();
  const clipId = randomUUID();
  beforeAll(async () => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.project.create({ data: { id: projectId, userId, title: "Backfill test", status: "SCENES_READY", layout: "LANDSCAPE", style: "2D", targetSeconds: 5, genre: "test", audience: "test", brief: "test" } });
    await prisma.scene.create({ data: { id: sceneId, projectId, index: 0, durationSec: 5, characterSlugs: [], objectSlugs: [], setting: "s", voiceover: "v", imagePrompt: "i", motionPrompt: "move", camera: "slow_push_in", imageStatus: "SUCCEEDED", clipStatus: "SUCCEEDED", audioStatus: "SUCCEEDED", selectedClipId: clipId } });
    await prisma.asset.create({ data: { id: clipId, projectId, sceneId, kind: "CLIP", source: "GENERATED", storageKey: "test.mp4", mime: "video/mp4", durationSec: 5, inputHash: "backfill-test", params: {}, version: 1 } });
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
});
