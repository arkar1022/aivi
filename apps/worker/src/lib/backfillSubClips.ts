import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@storyreel/db";

/** Idempotently creates one scene-image sub-clip for every legacy scene. */
export async function backfillSubClips(db: PrismaClient): Promise<number> {
  const scenes = await db.scene.findMany({ include: { subClips: { select: { id: true }, take: 1 } } });
  let created = 0;
  for (const scene of scenes) {
    let subClipId = scene.subClips[0]?.id;
    if (!subClipId) {
      subClipId = randomUUID();
      await db.sceneSubClip.create({ data: {
        id: subClipId, sceneId: scene.id, order: 1, durationSec: scene.durationSec,
        motionPrompt: scene.motionPrompt, camera: scene.camera ?? "static", imageSource: "SCENE_IMAGE",
        clipStatus: scene.clipStatus, selectedClipId: scene.selectedClipId,
      } });
      created++;
    }
    await db.asset.updateMany({ where: { sceneId: scene.id, kind: "CLIP", subClipId: null }, data: { subClipId } });
  }
  return created;
}
