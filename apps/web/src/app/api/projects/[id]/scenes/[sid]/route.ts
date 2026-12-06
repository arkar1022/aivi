import { NextRequest, NextResponse } from "next/server";
import { sceneSchema } from "@storyreel/core";
import { prisma } from "@storyreel/db";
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
 * Per ARCHITECTURE.md §5's staleness rule (schema.prisma's `model
 * Character` doc comment): editing `voiceover`/`imagePrompt`/
 * `motionPrompt` should mark this scene's downstream image/clip/audio
 * assets `STALE`. Not implemented here -- no `Asset` rows exist until M3,
 * so there is nothing yet to mark stale; a later task adds the cascade
 * once asset generation exists.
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

  try {
    const scene = await prisma.scene.update({
      where: { id: sceneId, projectId },
      data: parsed.data,
    });
    return NextResponse.json({ scene });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
