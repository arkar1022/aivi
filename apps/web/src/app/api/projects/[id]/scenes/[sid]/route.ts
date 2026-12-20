import { NextRequest, NextResponse } from "next/server";
import { sceneSchema } from "@storyreel/core";
import { Prisma, prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * PATCH /api/projects/:id/scenes/:sid (ARCHITECTURE.md §6.1 "review/edit
 * scenes"): lets the scenes review screen save edits to a single scene's
 * editable fields. Same shape as task-06's `characters/[cid]/route.ts`:
 * `requireProjectOwner` runs against the *route's* `:id` (the scene's own
 * `projectId`, never one read off the Scene row) so a caller can't use
 * someone else's `sid` to discover which project it belongs to; the Scene
 * is then looked up scoped to that same project id, so an `sid` from
 * another project 404s the same as an unowned project would.
 *
 * Per ARCHITECTURE.md §5's staleness rule, narration edits stale and
 * deselect audio; image prompt edits stale image + clip; motion/camera edits
 * stale clips. Existing asset rows remain as reusable takes, while the EDL
 * is cleared so export cannot silently use media that no longer matches.
 */
const patchBodySchema = sceneSchema
  .pick({ voiceover: true, imagePrompt: true, motionPrompt: true, camera: true, onScreenText: true })
  .partial();

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; sid: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, sid: sceneId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const parsed = patchBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const current = await prisma.scene.findFirst({
    where: { id: sceneId, projectId },
    select: { voiceover: true, imagePrompt: true, motionPrompt: true, camera: true },
  });
  if (!current) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

  const voiceChanged = parsed.data.voiceover !== undefined && parsed.data.voiceover !== current.voiceover;
  const imageChanged = parsed.data.imagePrompt !== undefined && parsed.data.imagePrompt !== current.imagePrompt;
  const motionChanged = (parsed.data.motionPrompt !== undefined && parsed.data.motionPrompt !== current.motionPrompt) ||
    (parsed.data.camera !== undefined && parsed.data.camera !== current.camera);

  try {
    const scene = await prisma.$transaction(async (tx) => {
      const updated = await tx.scene.update({
        where: { id: sceneId, projectId },
        data: {
          ...parsed.data,
          ...(voiceChanged ? { audioStatus: "STALE", selectedAudioId: null } : {}),
          ...(imageChanged ? { imageStatus: "STALE", selectedImageId: null, clipStatus: "STALE", selectedClipId: null } : {}),
          ...(motionChanged && !imageChanged ? { clipStatus: "STALE", selectedClipId: null } : {}),
        },
      });
      if (imageChanged) {
        await tx.sceneSubClip.updateMany({
          where: { sceneId, imageSource: "SCENE_IMAGE" },
          data: { clipStatus: "STALE", selectedClipId: null },
        });
      }
      if (voiceChanged || imageChanged || motionChanged) {
        await tx.project.update({ where: { id: projectId }, data: { edl: Prisma.DbNull } });
      }
      return updated;
    });
    return NextResponse.json({ scene });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
