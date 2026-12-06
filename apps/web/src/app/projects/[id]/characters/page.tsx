import { notFound, redirect } from "next/navigation";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../auth";
import { requireProjectOwner } from "../../../../lib/requireProjectAccess";
import { CharacterBoard } from "./CharacterBoard";

/**
 * `/projects/:id/characters` (this task's Goal: a character generation
 * board showing each character's generated takes with "Lock this one" and
 * "Generate"/"Regenerate", plus manual-upload fallback). Server component,
 * same gate + plain-field-`select` convention as `story/page.tsx`.
 *
 * The Change step for `CharacterBoard.tsx` calls for "a new, scoped
 * query" for each character's `Asset` rows "rather than widening the
 * shared `[id]/route.ts` response, to avoid a cross-task contract
 * change" -- that shared route has no `Character -> Asset` relation
 * declared in `packages/db/prisma/schema.prisma` (a bare `characterId`
 * column, no `@relation`/back-array), and adding one is a schema change
 * outside this task's Files allowed. This page instead runs two plain,
 * separately-scoped Prisma queries (characters, then their
 * `CHARACTER_IMAGE` assets by `characterId`) and groups them in-memory --
 * same outcome (each character's takes), no schema change, no widened
 * shared response.
 *
 * `CharacterBoard` has no client-fetchable "refresh" API of its own
 * (Files allowed names only `lock`/`upload`, not a board-read route) --
 * after a mutation (lock, upload, generate-enqueue) or an SSE
 * `CHARACTER_IMAGE` `SUCCEEDED`/`FAILED` message it calls `router.refresh()`
 * so this server component re-runs with fresh data, the same mechanism
 * `story/page.tsx`'s own `StoryReview` would use if it didn't already have
 * a project-state API route to re-fetch.
 */
export default async function CharactersPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    notFound();
  }

  const characters = await prisma.character.findMany({
    where: { projectId },
    select: {
      id: true,
      slug: true,
      name: true,
      lockedAssetId: true,
      order: true,
    },
    orderBy: { order: "asc" },
  });

  const assets = await prisma.asset.findMany({
    where: { projectId, kind: "CHARACTER_IMAGE", characterId: { in: characters.map((c) => c.id) } },
    select: {
      id: true,
      characterId: true,
      version: true,
      source: true,
      storageKey: true,
    },
    orderBy: { version: "asc" },
  });

  const assetsByCharacterId = new Map<string, typeof assets>();
  for (const asset of assets) {
    if (!asset.characterId) continue;
    const existing = assetsByCharacterId.get(asset.characterId) ?? [];
    existing.push(asset);
    assetsByCharacterId.set(asset.characterId, existing);
  }

  const initialCharacters = characters.map((character) => ({
    ...character,
    assets: assetsByCharacterId.get(character.id) ?? [],
  }));

  return (
    <main>
      <h1>Character board</h1>
      <CharacterBoard projectId={projectId} initialCharacters={initialCharacters} />
    </main>
  );
}
