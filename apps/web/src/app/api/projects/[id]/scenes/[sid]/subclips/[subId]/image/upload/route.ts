import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../../../auth";
import { presignPutUrl } from "../../../../../../../../../../lib/s3";
import { requireProjectOwner } from "../../../../../../../../../../lib/requireProjectAccess";

/** Upload a image take for one owned subclip. */
const bodySchema = z.object({
  filename: z
    .string()
    .min(1)
    .regex(/^[^/\\]+$/, "filename must not contain path separators")
    .refine((name) => name !== "." && name !== "..", "filename must not be a path traversal segment"),
  mime: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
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

  const scene = await prisma.sceneSubClip.findFirst({ where: { id: subId, sceneId, scene: { projectId }, imageSource: "FRESH" } });
  if (!scene) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const key = `projects/${projectId}/scenes/${sceneId}/subclips/${subId}/uploads/${randomUUID()}-${parsed.data.filename}`;
  const url = await presignPutUrl(key, { contentType: parsed.data.mime });

  const lastAsset = await prisma.asset.findFirst({
    where: { sceneId, subClipId: subId, kind: "SCENE_IMAGE" },
    orderBy: { version: "desc" },
  });
  const version = (lastAsset?.version ?? 0) + 1;

  const asset = await prisma.asset.create({
    data: {
      id: randomUUID(),
      projectId,
      sceneId,
      subClipId: subId,
      kind: "SCENE_IMAGE",
      source: "MANUAL_UPLOAD",
      storageKey: key,
      mime: parsed.data.mime,
      width: parsed.data.width,
      height: parsed.data.height,
      inputHash: createHash("sha256").update(key).digest("hex"),
      params: {},
      version,
    },
  });

  return NextResponse.json({ url, key, assetId: asset.id }, { status: 200 });
}
