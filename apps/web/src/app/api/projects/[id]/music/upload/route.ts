import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { presignPutUrl } from "../../../../../../lib/s3";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/music/upload (M6 Editor's "music + ducking" --
 * ARCHITECTURE.md §15 M6 line). Same shape as the scene-scoped `clip/
 * upload` and `audio/upload` routes (same path-traversal-guarded
 * `bodySchema`, same "create the `Asset` row before the actual upload
 * completes" pattern) but project-scoped rather than scene-scoped: music
 * is a whole-project track (§9's EDL `tracks.music`), so the created
 * `Asset` has `sceneId: null` and lives under
 * `projects/{id}/music-uploads/` rather than a per-scene prefix.
 */
const bodySchema = z.object({
  filename: z
    .string()
    .min(1)
    .regex(/^[^/\\]+$/, "filename must not contain path separators")
    .refine((name) => name !== "." && name !== "..", "filename must not be a path traversal segment"),
  mime: z.string().min(1),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const key = `projects/${projectId}/music-uploads/${randomUUID()}-${parsed.data.filename}`;
  const url = await presignPutUrl(key, { contentType: parsed.data.mime });

  const lastAsset = await prisma.asset.findFirst({
    where: { projectId, kind: "MUSIC" },
    orderBy: { version: "desc" },
  });
  const version = (lastAsset?.version ?? 0) + 1;

  const asset = await prisma.asset.create({
    data: {
      id: randomUUID(),
      projectId,
      sceneId: null,
      kind: "MUSIC",
      source: "MANUAL_UPLOAD",
      storageKey: key,
      mime: parsed.data.mime,
      inputHash: createHash("sha256").update(key).digest("hex"),
      params: {},
      version,
    },
  });

  return NextResponse.json({ url, key, assetId: asset.id }, { status: 200 });
}
