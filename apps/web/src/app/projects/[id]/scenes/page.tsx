import { notFound, redirect } from "next/navigation";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../auth";
import { requireProjectOwner } from "../../../../lib/requireProjectAccess";
import { SceneBoard } from "./SceneBoard";

/**
 * `/projects/:id/scenes` (ARCHITECTURE.md §4.1, §4.3, §5, §6.1 "review/edit
 * scenes"). Server component: session + `requireProjectOwner` gate
 * (matching `story/page.tsx`'s pattern), then a plain-field `select` (never
 * the full Prisma row -- no `Date`/`Decimal` fields cross the
 * server/client boundary this way) to hand `SceneBoard` a serializable
 * initial snapshot.
 *
 * Also touched (task-07, not in Files allowed, no other owner): widened
 * the snapshot with `imageStatus`/`selectedImageId` plus each scene's own
 * `SCENE_IMAGE`/`SCENE_IMAGE_PROCESSED` `Asset` rows, grouped in memory by
 * `sceneId` -- same "two plain, separately-scoped Prisma queries, no new
 * relation" pattern task-05 used for `characters/page.tsx` (`Scene` has no
 * declared `assets` relation in `packages/db/prisma/schema.prisma` either;
 * adding one is a schema change outside this task's Files allowed).
 *
 * Task 6 (M4 Voice): widened further with `audioStatus`/`selectedAudioId`
 * plus each scene's `AUDIO`/`SUBTITLE` `Asset` rows, merged into the same
 * per-scene `assets` array the image task-07 snapshot already builds (one
 * widened `kind` filter, one grouping pass -- no second query needed).
 *
 * Task 5 (M5 Video): widened further with `clipStatus`/`selectedClipId`
 * plus each scene's `CLIP` `Asset` rows, same "one widened `kind` filter,
 * one grouping pass" merge into `assets` -- no second query, no new
 * relation.
 */
export default async function ScenesPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    notFound();
  }

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      status: true,
      scenes: {
        select: {
          id: true,
          index: true,
          voiceover: true,
          imagePrompt: true,
          motionPrompt: true,
          durationSec: true,
          camera: true,
          onScreenText: true,
          imageStatus: true,
          selectedImageId: true,
          audioStatus: true,
          selectedAudioId: true,
          clipStatus: true,
          selectedClipId: true,
        },
        orderBy: { index: "asc" },
      },
    },
  });
  if (!project) {
    notFound();
  }

  const sceneIds = project.scenes.map((scene) => scene.id);
  const assets = await prisma.asset.findMany({
    where: {
      projectId,
      kind: { in: ["SCENE_IMAGE", "SCENE_IMAGE_PROCESSED", "AUDIO", "SUBTITLE", "CLIP"] },
      sceneId: { in: sceneIds },
    },
    select: {
      id: true,
      sceneId: true,
      kind: true,
      version: true,
      source: true,
      storageKey: true,
    },
    orderBy: { version: "asc" },
  });

  const assetsBySceneId = new Map<string, typeof assets>();
  for (const asset of assets) {
    if (!asset.sceneId) continue;
    const existing = assetsBySceneId.get(asset.sceneId) ?? [];
    existing.push(asset);
    assetsBySceneId.set(asset.sceneId, existing);
  }

  const initialScenes = project.scenes.map((scene) => ({
    ...scene,
    assets: assetsBySceneId.get(scene.id) ?? [],
  }));

  return (
    <main>
      <h1>Scenes review</h1>
      <SceneBoard projectId={projectId} initialStatus={project.status} initialScenes={initialScenes} />
    </main>
  );
}
