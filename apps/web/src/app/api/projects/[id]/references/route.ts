import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { presignPutUrl } from "../../../../../lib/s3";

/**
 * POST /api/projects/:id/references (ARCHITECTURE.md §11 "presign upload
 * -> returns PUT URL"; §12 "Uploads go directly to S3 with presigned URLs
 * scoped to projects/{id}/uploads/" — this route's scope is specifically
 * `projects/{id}/refs/` per the Goal line, since reference images are a
 * distinct upload kind from the generic uploads bucket path).
 */
const bodySchema = z.object({
  filename: z.string().min(1),
  mime: z.string().min(1),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const key = `projects/${projectId}/refs/${randomUUID()}-${parsed.data.filename}`;
  const url = await presignPutUrl(key, { contentType: parsed.data.mime });

  return NextResponse.json({ url, key }, { status: 200 });
}
