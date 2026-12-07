import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../auth";
import { requireProjectOwner } from "../../../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/scenes/:sid/clip/select (task-04's Goal: "pick
 * between CLIP takes"). Same shape as `audio/select/route.ts`:
 * `requireProjectOwner` against the route's own `:id`, then the posted
 * `assetId` is never trusted at face value -- it must resolve to an
 * `Asset` row that actually belongs to *this* scene and is `kind="CLIP"`
 * (`prisma.asset.findFirst({ id: assetId, sceneId, kind: "CLIP" })`, 404 if
 * not), so a caller can't select a take belonging to another scene/project
 * or a non-clip asset just by guessing/enumerating an asset id.
 */
const bodySchema = z.object({
  assetId: z.string(),
});

export async function POST(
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

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const asset = await prisma.asset.findFirst({
    where: { id: parsed.data.assetId, sceneId, kind: "CLIP" },
  });
  if (!asset) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  try {
    const scene = await prisma.scene.update({
      where: { id: sceneId, projectId },
      data: { selectedClipId: parsed.data.assetId },
    });
    return NextResponse.json({ scene });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
