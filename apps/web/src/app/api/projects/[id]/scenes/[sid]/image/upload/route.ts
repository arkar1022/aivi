import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../../auth";
import { presignPutUrl } from "../../../../../../../../lib/s3";
import { requireProjectOwner } from "../../../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/scenes/:sid/image/upload (this task's Goal:
 * "manual-upload presign, same pattern as Task 5's character upload").
 * Identical shape to `characters/[cid]/upload/route.ts` -- same
 * `bodySchema` (including the path-traversal filename guard), same
 * "row exists before the object necessarily does" `Asset` pattern -- just
 * scoped to `sceneId` instead of `characterId` and the `SCENE_IMAGE` kind
 * at `projects/{id}/scenes/{sid}/uploads/` instead of the character prefix.
 *
 * `requireProjectOwner` runs against the route's own `:id`, then the
 * `Scene` lookup is scoped to that same project id (`sid` from another
 * project 404s), matching `scenes/[sid]/route.ts`'s PATCH and this task's
 * own `retry`/`select` routes.
 */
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

  const scene = await prisma.scene.findUnique({ where: { id: sceneId, projectId } });
  if (!scene) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const key = `projects/${projectId}/scenes/${sceneId}/uploads/${randomUUID()}-${parsed.data.filename}`;
  const url = await presignPutUrl(key, { contentType: parsed.data.mime });

  const lastAsset = await prisma.asset.findFirst({
    where: { sceneId, kind: "SCENE_IMAGE" },
    orderBy: { version: "desc" },
  });
  const version = (lastAsset?.version ?? 0) + 1;

  const asset = await prisma.asset.create({
    data: {
      id: randomUUID(),
      projectId,
      sceneId,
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
