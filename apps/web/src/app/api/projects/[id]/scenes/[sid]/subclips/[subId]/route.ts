import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { cameraMoveSchema } from "@storyreel/core";
import { Prisma, prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../auth";
import { requireProjectOwner } from "../../../../../../../../lib/requireProjectAccess";

const bodySchema = z.object({
  motionPrompt: z.string().min(1).optional(),
  camera: cameraMoveSchema.optional(),
  imagePrompt: z.string().min(1).optional(),
}).strict();

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; sid: string; subId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });

  const { id: projectId, sid: sceneId, subId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });

  const current = await prisma.sceneSubClip.findFirst({ where: { id: subId, sceneId, scene: { projectId } } });
  if (!current) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  if (parsed.data.imagePrompt !== undefined && current.imageSource !== "FRESH") {
    return NextResponse.json({ error: "VALIDATION_ERROR" }, { status: 400 });
  }

  const imageChanged = parsed.data.imagePrompt !== undefined && parsed.data.imagePrompt !== current.imagePrompt;
  const clipChanged = imageChanged ||
    (parsed.data.motionPrompt !== undefined && parsed.data.motionPrompt !== current.motionPrompt) ||
    (parsed.data.camera !== undefined && parsed.data.camera !== current.camera);
  const subClip = await prisma.$transaction(async (tx) => {
    const updated = await tx.sceneSubClip.update({
      where: { id: subId },
      data: {
        ...parsed.data,
        ...(clipChanged ? { clipStatus: "STALE", selectedClipId: null } : {}),
        ...(imageChanged ? { imageStatus: "STALE", selectedImageId: null } : {}),
      },
    });
    if (clipChanged) await tx.project.update({ where: { id: projectId }, data: { edl: Prisma.DbNull } });
    return updated;
  });
  return NextResponse.json({ subClip });
}
