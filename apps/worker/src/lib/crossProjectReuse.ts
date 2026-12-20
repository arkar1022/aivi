import type { PrismaClient } from "@storyreel/db";

/**
 * Workflow upgrade (from the free-tier research brief's "do first" list):
 * the existing per-scene/per-character `inputHash` dedupe only ever matches
 * within ONE scene or character row (its hash includes that row's own
 * locked-character-asset-IDs, which are unique per project by
 * construction, so it can never hit across projects even for byte-
 * identical prompt text). This is a SEPARATE, additional check: before
 * paying for a fresh generation, look for an image this SAME user already
 * generated -- in any of their own other projects -- with the exact same
 * prompt text and aspect ratio. A real win for a user who reuses a
 * recurring character or composition across multiple videos.
 *
 * Scoped to the requesting user's own projects only (`project.userId`),
 * never global across all users -- confirmed as the intended scope before
 * building this, since a global cache would mean one user's generated
 * image could silently appear in a different user's video without either
 * of them knowing.
 *
 * No bytes are copied: the match's own `storageKey` is reused as-is on a
 * brand-new `Asset` row scoped to the current project/scene/character.
 * This is safe because `/api/projects/:id/assets/:assetId` (the only route
 * that ever reads an Asset's `storageKey`) authorizes on the NEW row's own
 * `projectId`, never on the storage key's path, and nothing in this
 * codebase ever deletes an S3/MinIO object once written (confirmed by
 * grep), so an old project's object staying referenced by a different
 * project's Asset row is never at risk of going stale out from under it.
 */
export interface ReusableAssetMatch {
  sourceAssetId: string;
  storageKey: string;
  mime: string;
  width: number | null;
  height: number | null;
  provider: string | null;
  credentialId: string | null;
}

export async function findReusableImageAsset(
  prisma: PrismaClient,
  opts: {
    userId: string;
    kind: "SCENE_IMAGE" | "CHARACTER_IMAGE" | "OBJECT_IMAGE";
    prompt: string;
    aspectRatio: string;
  },
): Promise<ReusableAssetMatch | null> {
  // Asset has no declared Prisma relation to Project (a bare `projectId`
  // column, same reason several other processors in this codebase run two
  // plain queries instead of a nested `include`/relation filter) -- resolve
  // the user's own project ids first, then scope the Asset query to them.
  const ownProjects = await prisma.project.findMany({ where: { userId: opts.userId }, select: { id: true } });
  if (ownProjects.length === 0) return null;

  const asset = await prisma.asset.findFirst({
    where: {
      kind: opts.kind,
      source: "GENERATED",
      projectId: { in: ownProjects.map((p) => p.id) },
      AND: [
        { params: { path: ["prompt"], equals: opts.prompt } },
        { params: { path: ["aspectRatio"], equals: opts.aspectRatio } },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      storageKey: true,
      mime: true,
      width: true,
      height: true,
      provider: true,
      credentialId: true,
    },
  });
  if (!asset) return null;
  return {
    sourceAssetId: asset.id,
    storageKey: asset.storageKey,
    mime: asset.mime,
    width: asset.width,
    height: asset.height,
    provider: asset.provider,
    credentialId: asset.credentialId,
  };
}
