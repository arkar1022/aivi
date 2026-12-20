import { createHash, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { prisma } from "@storyreel/db";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER, renderKenBurns } from "@storyreel/core";
import { auth } from "../../../../../../auth";
import { createS3Client, s3Bucket } from "../../../../../../lib/s3";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/media/ken-burns (M6 Editor Task 4's "image becomes
 * Ken Burns clip" -- §9's editor-features line). Unlike M5 Task 2's own
 * `renderKenBurns` call site (`apps/worker/src/processors/videoClip.ts`'s
 * `attemptGenerate`, which only reaches for it once the video-provider
 * ladder is fully exhausted), this route calls it directly and
 * deliberately: the user picked a still image from the project's media
 * library and asked for a Ken Burns clip from it, so there's no ladder to
 * exhaust first.
 *
 * Asset is any image-bearing kind (SCENE_IMAGE, SCENE_IMAGE_PROCESSED,
 * CHARACTER_IMAGE, REFERENCE, UPLOAD), must belong to this project --
 * same "404, never 403, and never distinguishable from not-found" shape as
 * every other project-scoped route. Dimensions come from the asset's own
 * `width`/`height` when set, else the same
 * `VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].hfSpace480p`
 * fallback `videoClip.ts` itself falls back to for an image asset with no
 * explicit size.
 *
 * The created `Asset` is project-level (`kind: "CLIP"`, `source:
 * "FALLBACK"`, `sceneId: null`) -- a library clip, not attached to any
 * scene, so the editor's media library can offer it for a `createSwapAsset
 * Command` drop onto any track entry.
 */
const bodySchema = z.object({
  assetId: z.string().min(1),
  durationSec: z.number().positive(),
});

const IMAGE_ASSET_KINDS = new Set([
  "SCENE_IMAGE",
  "SCENE_IMAGE_PROCESSED",
  "CHARACTER_IMAGE",
  "OBJECT_IMAGE",
  "REFERENCE",
  "UPLOAD",
]);

async function streamToBuffer(body: unknown): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer | Uint8Array>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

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

  const sourceAsset = await prisma.asset.findUnique({ where: { id: parsed.data.assetId } });
  if (!sourceAsset || sourceAsset.projectId !== projectId || !IMAGE_ASSET_KINDS.has(sourceAsset.kind)) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const project = access.project;
  const kenBurnsSize = VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].hfSpace480p;
  const width = sourceAsset.width ?? kenBurnsSize.w;
  const height = sourceAsset.height ?? kenBurnsSize.h;

  const s3 = createS3Client();
  const getRes = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: sourceAsset.storageKey }));
  const imageBytes = await streamToBuffer(getRes.Body);

  const video = await renderKenBurns(imageBytes, { durationSec: parsed.data.durationSec, width, height });

  const storageKey = `projects/${projectId}/media/ken-burns/${randomUUID()}.mp4`;
  await s3.send(
    new PutObjectCommand({ Bucket: s3Bucket(), Key: storageKey, Body: video, ContentType: "video/mp4" }),
  );

  const lastAsset = await prisma.asset.findFirst({
    where: { projectId, kind: "CLIP", sceneId: null },
    orderBy: { version: "desc" },
  });
  const version = (lastAsset?.version ?? 0) + 1;

  const asset = await prisma.asset.create({
    data: {
      id: randomUUID(),
      projectId,
      sceneId: null,
      kind: "CLIP",
      source: "FALLBACK",
      storageKey,
      mime: "video/mp4",
      width,
      height,
      durationSec: parsed.data.durationSec,
      inputHash: createHash("sha256").update(`${sourceAsset.id}|${parsed.data.durationSec}`).digest("hex"),
      params: { sourceAssetId: sourceAsset.id, durationSec: parsed.data.durationSec },
      version,
    },
  });

  return NextResponse.json({ assetId: asset.id, storageKey, width, height }, { status: 200 });
}
