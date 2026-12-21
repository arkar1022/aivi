import { notFound, redirect } from "next/navigation";
import { prisma } from "@storyreel/db";
import { usesStorytellingV2 } from "@storyreel/core";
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
      targetSeconds: true,
      tone: true,
      language: true,
      createdAt: true,
      version: true,
      imageProvider: true,
      characters: { select: { lockedAssetId: true, slug: true, name: true } },
      objects: { select: { lockedAssetId: true } },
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
          speakerSlug: true,
          imageStatus: true,
          selectedImageId: true,
          audioStatus: true,
          selectedAudioId: true,
          clipStatus: true,
          selectedClipId: true,
          subClips: {
            orderBy: { order: "asc" },
            select: { id: true, order: true, durationSec: true, motionPrompt: true, camera: true, imageSource: true, imagePrompt: true, imageStatus: true, selectedImageId: true, clipStatus: true, selectedClipId: true },
          },
        },
        orderBy: { index: "asc" },
      },
    },
  });
  if (!project) {
    notFound();
  }

  const sceneScriptJobs = await prisma.job.findMany({
    where: { projectId, type: "SCENE_SCRIPT" },
    select: {
      id: true,
      status: true,
      attempt: true,
      maxAttempts: true,
      errorCode: true,
      errorMessage: true,
      startedAt: true,
      finishedAt: true,
      events: {
        where: { message: "SCENE_SCRIPT_PROGRESS" },
        orderBy: { at: "desc" },
        take: 1,
        select: { data: true },
      },
    },
    orderBy: { finishedAt: "desc" },
  });
  const sceneScriptRecord = sceneScriptJobs.find((job) => job.status === "QUEUED" || job.status === "RUNNING") ?? sceneScriptJobs[0] ?? null;
  const scriptProgress = sceneScriptRecord?.events[0]?.data as {
    completedScenes: number;
    totalScenes: number;
    fromScene: number;
    toScene: number;
    phase: string;
  } | null | undefined;
  const initialScriptJob = sceneScriptRecord
    ? {
        id: sceneScriptRecord.id,
        status: sceneScriptRecord.status,
        attempt: sceneScriptRecord.attempt,
        maxAttempts: sceneScriptRecord.maxAttempts,
        errorCode: sceneScriptRecord.errorCode,
        errorMessage: sceneScriptRecord.errorMessage,
        progress: scriptProgress ?? null,
        sceneCount: Math.ceil(project.targetSeconds / 5),
      }
    : null;

  const sceneIds = project.scenes.map((scene) => scene.id);
  const [assets, failedSceneJobs, hfCredentials] = await Promise.all([prisma.asset.findMany({
    where: {
      projectId,
      kind: { in: ["SCENE_IMAGE", "SCENE_IMAGE_PROCESSED", "AUDIO", "SUBTITLE", "CLIP"] },
      sceneId: { in: sceneIds },
    },
    select: {
      id: true,
      sceneId: true,
      subClipId: true,
      kind: true,
      version: true,
      source: true,
      storageKey: true,
      provider: true,
    },
    orderBy: { version: "asc" },
  }), prisma.job.findMany({
    where: { projectId, sceneId: { in: sceneIds }, status: "FAILED" },
    select: {
      sceneId: true,
      type: true,
      errorCode: true,
      errorMessage: true,
      finishedAt: true,
      events: { where: { message: "FAILED" }, orderBy: { at: "desc" }, take: 1, select: { data: true } },
    },
    orderBy: { finishedAt: "desc" },
  }), prisma.providerCredential.findMany({
    where: { provider: "hf_space", enabled: true },
    orderBy: { priority: "asc" },
    select: { label: true, status: true, quotaResetAt: true, meta: true },
  })]);

  const videoQuotaAccounts = hfCredentials.map((credential) => {
    const meta = credential.meta && typeof credential.meta === "object" && !Array.isArray(credential.meta)
      ? credential.meta as Record<string, unknown>
      : {};
    const quota = meta.hfZeroGpuQuota && typeof meta.hfZeroGpuQuota === "object" && !Array.isArray(meta.hfZeroGpuQuota)
      ? meta.hfZeroGpuQuota as Record<string, unknown>
      : {};
    const runs = quota.runs && typeof quota.runs === "object" && !Array.isArray(quota.runs)
      ? quota.runs as Record<string, unknown>
      : {};
    return {
      label: credential.label,
      status: credential.status,
      dailyGpuAllowance: typeof quota.base === "number" ? quota.base : null,
      remainingGpuSeconds: typeof quota.current === "number" ? quota.current : null,
      remainingRuns: typeof runs.remaining === "number" ? runs.remaining : null,
      gpuResetAt: typeof quota.resetsAt === "string" ? quota.resetsAt : null,
      runResetAt: typeof runs.resetsAt === "string" ? runs.resetsAt : null,
      resetAt: credential.quotaResetAt?.toISOString() ?? null,
      quotaCheckError: typeof meta.hfZeroGpuQuotaCheckError === "string" ? meta.hfZeroGpuQuotaCheckError : null,
    };
  });

  // "Generated by" labelling: each Asset's own `provider` column (written
  // by the worker processor that made it -- see sceneImage.ts/videoClip.ts/
  // ttsFitCheck.ts's own `usedProvider` tracking) is the real engine for
  // THAT take, which can differ take to take once a fallback ladder is in
  // play (e.g. scene 1's clip from a real HF account, scene 2's from the
  // Ken Burns fallback).
  const assetsBySceneId = new Map<string, typeof assets>();
  for (const asset of assets) {
    if (!asset.sceneId) continue;
    const existing = assetsBySceneId.get(asset.sceneId) ?? [];
    existing.push(asset);
    assetsBySceneId.set(asset.sceneId, existing);
  }

  const failedJobByStage = new Map<string, (typeof failedSceneJobs)[number]>();
  for (const job of failedSceneJobs) {
    if (!job.sceneId) continue;
    const key = `${job.sceneId}:${job.type}`;
    if (!failedJobByStage.has(key)) failedJobByStage.set(key, job);
  }

  const retryDelay = (sceneId: string, type: string): number | null => {
    const data = failedJobByStage.get(`${sceneId}:${type}`)?.events[0]?.data;
    if (data && typeof data === "object" && !Array.isArray(data) && "retryAfterSec" in data) {
      const value = data.retryAfterSec;
      return typeof value === "number" ? value : null;
    }
    return null;
  };

  const characterNameBySlug = new Map(project.characters.map((c) => [c.slug, c.name]));

  const initialScenes = project.scenes.map((scene) => ({
    ...scene,
    assets: assetsBySceneId.get(scene.id) ?? [],
    speakerName: scene.speakerSlug ? (characterNameBySlug.get(scene.speakerSlug) ?? scene.speakerSlug) : null,
    imageErrorCode: failedJobByStage.get(`${scene.id}:SCENE_IMAGE`)?.errorCode ?? null,
    imageErrorMessage: failedJobByStage.get(`${scene.id}:SCENE_IMAGE`)?.errorMessage ?? null,
    imageRetryAfterSec: retryDelay(scene.id, "SCENE_IMAGE"),
    audioErrorCode: failedJobByStage.get(`${scene.id}:TTS`)?.errorCode ?? null,
    audioErrorMessage: failedJobByStage.get(`${scene.id}:TTS`)?.errorMessage ?? null,
    audioRetryAfterSec: retryDelay(scene.id, "TTS"),
    clipErrorCode: failedJobByStage.get(`${scene.id}:VIDEO_CLIP`)?.errorCode ?? null,
    clipErrorMessage: failedJobByStage.get(`${scene.id}:VIDEO_CLIP`)?.errorMessage ?? null,
    clipRetryAfterSec: retryDelay(scene.id, "VIDEO_CLIP"),
  }));

  // Bug fix: generating a scene's image silently no-ops (no error, no
  // progress -- apps/worker/src/processors/sceneImage.ts's own
  // CHARACTER_NOT_LOCKED skip branch) until every character used in a
  // scene has a locked reference take. SceneBoard has no other way to know
  // this, so it's surfaced here instead of leaving "Generate images" look
  // broken.
  const allCharactersLocked = project.characters.every((c) => c.lockedAssetId) && project.objects.every((o) => o.lockedAssetId);

  return (
    <main className="page-container">
      <div className="page-heading">
        <p className="eyebrow">Step 3 of 3</p>
        <h1>Scenes review</h1>
        <p>Generate each scene's image, voiceover and motion, then move on to the editor.</p>
      </div>
      <SceneBoard
        projectId={projectId}
        initialStatus={project.status}
        initialScenes={initialScenes}
        videoQuotaAccounts={videoQuotaAccounts}
        allCharactersLocked={allCharactersLocked}
        hasObjects={project.objects.length > 0}
        initialScriptJob={initialScriptJob}
        initialScriptStyle={project.tone}
        languageCode={project.language}
        storytellingV2={usesStorytellingV2(project.createdAt)}
        initialImageProvider={project.imageProvider}
        projectVersion={project.version}
      />
    </main>
  );
}
