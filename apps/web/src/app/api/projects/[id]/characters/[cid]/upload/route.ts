import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../auth";
import { presignPutUrl } from "../../../../../../../lib/s3";
import { requireProjectOwner } from "../../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/characters/:cid/upload (this task's Goal: "a
 * manual-upload fallback (reusing the existing presign pattern) when a
 * take isn't good enough"). Same `bodySchema` shape -- including the
 * path-traversal filename guard -- as `references/route.ts`'s presign
 * route (Read-first reference, never edited): a bare filename, no `/`,
 * `\`, `.` or `..` segment, so it can't escape the
 * `projects/{id}/characters/{cid}/uploads/` prefix once interpolated into
 * the S3 key below.
 *
 * `requireProjectOwner` runs against the route's own `:id`, then the
 * `Character` lookup is scoped to that same project id (`cid` from
 * another project 404s), matching the `[cid]/route.ts` PATCH / this
 * task's `lock` route.
 *
 * Creates the `Asset(kind="CHARACTER_IMAGE", source="MANUAL_UPLOAD")` row
 * eagerly -- before the client has actually PUT the file to the presigned
 * URL -- same "row exists before the object necessarily does" pattern
 * Task 1 used for `ReferenceImage` (the client supplies `width`/`height`
 * measured client-side; this route never reads the file body). `version`
 * is the next version for this character's `CHARACTER_IMAGE` assets, so a
 * manual upload takes its place in the same per-character version
 * sequence `characterImage.ts`'s generated takes use. `inputHash` has no
 * generation inputs to hash for a manual upload (unlike the GENERATED
 * path's provider/model/prompt hash) -- a hash of the storageKey keeps the
 * column non-empty and unique per upload without implying a dedupe
 * relationship with any other Asset. `params` is `{}` for the same reason
 * (no generation params apply to a manual upload).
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

  const character = await prisma.character.findUnique({ where: { id: characterId, projectId } });
  if (!character) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const key = `projects/${projectId}/characters/${characterId}/uploads/${randomUUID()}-${parsed.data.filename}`;
  const url = await presignPutUrl(key, { contentType: parsed.data.mime });

  const lastAsset = await prisma.asset.findFirst({
    where: { characterId, kind: "CHARACTER_IMAGE" },
    orderBy: { version: "desc" },
  });
  const version = (lastAsset?.version ?? 0) + 1;

  const asset = await prisma.asset.create({
    data: {
      id: randomUUID(),
      projectId,
      characterId,
      kind: "CHARACTER_IMAGE",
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
