import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../../../auth";
import { requireProjectOwner } from "../../../../../../../../../../lib/requireProjectAccess";

/** Select a image take for one owned subclip. */
const bodySchema = z.object({
  assetId: z.string(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; sid: string; subId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, sid: sceneId, subId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const subClip = await prisma.sceneSubClip.findFirst({ where: { id: subId, sceneId, scene: { projectId }, imageSource: "FRESH" } });
  if (!subClip) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

  const asset = await prisma.asset.findFirst({
    where: { id: parsed.data.assetId, sceneId, subClipId: subId, kind: "SCENE_IMAGE" },
  });
  if (!asset) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  try {
    const scene = await prisma.sceneSubClip.update({
      where: { id: subId },
      // Selecting an older take is an explicit user choice to reuse it,
      // including after script regeneration marked the previous output stale.
      data: { selectedImageId: parsed.data.assetId, imageStatus: "SUCCEEDED", clipStatus: "STALE", selectedClipId: null },
    });
    return NextResponse.json({ subClip: scene });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
