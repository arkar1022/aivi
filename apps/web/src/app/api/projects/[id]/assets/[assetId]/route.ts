import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";
import { presignGetUrl } from "../../../../../../lib/s3";

/**
 * GET /api/projects/:id/assets/:assetId — serves a generated/uploaded
 * `Asset`'s bytes to the browser. The MinIO bucket has no public-read
 * policy (`infra/docker-compose.yml`'s `minio-create-bucket` job only
 * runs `s3 mb`), so a character/scene board's `<img src>` can't point at
 * `storageKey` directly; this route checks project ownership, then
 * 307-redirects to a short-lived presigned GET URL — a browser `<img>`
 * tag follows the redirect transparently, so callers just set
 * `src={"/api/projects/" + projectId + "/assets/" + assetId}`.
 *
 * Found missing while reviewing Task 5 (M3 Images): without this route,
 * no generated or uploaded image is ever viewable anywhere in the app —
 * not a gap specific to characters, so it lives at the project level
 * rather than nested under `characters/` or `scenes/`.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; assetId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, assetId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const asset = await prisma.asset.findFirst({ where: { id: assetId, projectId } });
  if (!asset) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const url = await presignGetUrl(asset.storageKey);
  return NextResponse.redirect(url, { status: 307 });
}
