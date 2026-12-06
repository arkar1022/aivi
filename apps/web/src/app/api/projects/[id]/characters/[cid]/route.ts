import { NextRequest, NextResponse } from "next/server";
import { characterSchema } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * PATCH /api/projects/:id/characters/:cid (ARCHITECTURE.md §6.1 "edit
 * character"): lets the story/review screen save edits to a single
 * character's editable fields. `requireProjectOwner` runs against the
 * *route's* `:id` (not a project id read off the Character row) so a
 * caller can't use someone else's `cid` to discover which project it
 * belongs to; the Character is then looked up scoped to that same
 * project id, so a `cid` from another project 404s the same as an
 * unowned project would, matching the existing `references` /
 * `story/generate` cross-user 404-not-403 shape.
 */
const patchBodySchema = characterSchema
  .pick({ name: true, description: true, imagePrompt: true, visualAnchor: true })
  .partial();

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; cid: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, cid: characterId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const parsed = patchBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const character = await prisma.character.update({
      where: { id: characterId, projectId },
      data: parsed.data,
    });
    return NextResponse.json({ character });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
