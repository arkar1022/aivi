import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { refTagSchema } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { presignPutUrl } from "../../../../../lib/s3";
import { requireProjectOwner } from "../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/references (ARCHITECTURE.md §11 "presign upload
 * -> returns PUT URL"; §12 "Uploads go directly to S3 with presigned URLs
 * scoped to projects/{id}/uploads/" — this route's scope is specifically
 * `projects/{id}/refs/` per the Goal line, since reference images are a
 * distinct upload kind from the generic uploads bucket path).
 *
 * `filename` is restricted to a single path segment (no `/`, `\`, or `..`)
 * so it cannot escape the `projects/{id}/refs/` prefix once interpolated
 * into the S3 key below — a malformed value is rejected (400), not
 * silently stripped.
 *
 * Alongside presigning, this also creates the `ReferenceImage` row
 * (packages/core/src/schemas/referenceImage.ts / packages/db/prisma's
 * `ReferenceImage` model) so `storyPlan.ts`'s existing
 * `prisma.referenceImage.findMany(...)` returns real rows once the client
 * PUTs the file to the presigned URL. The caller supplies the image's
 * pixel `width`/`height` (measured client-side — this route never reads
 * the file body, only presigns it) and an optional `tag`, defaulting to
 * `"OTHER"` when omitted. Response: `{ url, key, referenceImageId }`.
 */
const bodySchema = z.object({
  filename: z
    .string()
    .min(1)
    .regex(/^[^/\\]+$/, "filename must not contain path separators")
    .refine((name) => name !== "." && name !== "..", "filename must not be a path traversal segment"),
  mime: z.string().min(1),
  tag: refTagSchema.default("OTHER"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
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

  const key = `projects/${projectId}/refs/${randomUUID()}-${parsed.data.filename}`;
  const url = await presignPutUrl(key, { contentType: parsed.data.mime });

  const reference = await prisma.referenceImage.create({
    data: {
      id: randomUUID(),
      projectId,
      storageKey: key,
      tag: parsed.data.tag,
      width: parsed.data.width,
      height: parsed.data.height,
    },
  });

  return NextResponse.json({ url, key, referenceImageId: reference.id }, { status: 200 });
}
