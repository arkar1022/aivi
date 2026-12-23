"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { scriptStyleSchema } from "@storyreel/core/src/schemas/scriptStyle";
import type { ScriptStyleId } from "@storyreel/core/src/schemas/scriptStyle";
// Deep path like the imports above: the package root pulls in node-only modules.
import { rollupClipStatus } from "@storyreel/core/src/pipeline/sceneTiming";
import { describeApiError, describeProviderFailure, type ApiErrorDetails } from "../../../../lib/userFacingErrors";
import { ScriptStylePicker } from "../../../ScriptStylePicker";

/**
 * `/projects/:id/scenes` review/edit screen (ARCHITECTURE.md §4.1, §4.3,
 * §4.4, §5, §6.1). Plain controlled UI, same convention as
 * `story/StoryReview.tsx` / `characters/CharacterBoard.tsx` (no
 * form-library/CSS dependency, direct `fetch` calls to the existing REST
 * routes).
 *
 * - Scene cards, index order: editable `voiceover` / `imagePrompt` /
 *   `motionPrompt`; saved on blur via `PATCH /api/projects/:id/scenes/:sid`.
 * - Fetches `GET /api/projects/:id/estimate` once on load and again
 *   whenever `status` changes, and renders its `costUsd`/`timeSeconds`.
 * - "Approve scenes" (shown once scenes exist, `status === "CHARACTERS_READY"`
 *   -- there is no separate "scenes generated" status in `ProjectStatus`,
 *   so non-empty `scenes` is the signal): `POST
 *   /projects/:id/scenes/approve` (this task's new route -- sets
 *   `status="SCENES_READY"`).
 * - "Generate images" board-wide button: `POST /api/projects/:id/scenes/run`
 *   body `{ stages: ["image"] }` (task-06's route, all scenes).
 * - Per-scene thumbnails: each scene's `SCENE_IMAGE`/`SCENE_IMAGE_PROCESSED`
 *   `Asset` rows (`page.tsx`'s Also-touched snapshot), rendered via the
 *   asset-serving route `/api/projects/:id/assets/:assetId` (found during
 *   Task 5's review, now reused here the same way `CharacterBoard.tsx`
 *   does) -- same "307-redirect to a presigned GET URL" contract, so a
 *   plain `<img src>` just works. Per §4.4 "keep the original", the
 *   processed take is the "real" preview and the raw `SCENE_IMAGE` is only
 *   the fallback when no processed variant exists yet for that take's
 *   `version`.
 * - Per-scene retry (optionally editing the prompt first): `POST
 *   .../image/retry` body `{ editPrompt? }` (this task's new route).
 * - Per-scene upload fallback: same client-side `Image` dimension
 *   measurement -> presign -> direct `PUT` pattern as `CharacterBoard.tsx`.
 * - Per-scene select-a-take control (shown once more than one take exists):
 *   `POST .../image/select` body `{ assetId }` (this task's new route).
 * - No board-read API route is in this task's Files allowed, so after any
 *   image mutation this calls `router.refresh()` (same rationale as
 *   `CharacterBoard.tsx`): the server component re-runs its own scoped
 *   Prisma queries and this component re-renders with fresh props.
 *
 * Task 6 (M4 Voice) adds the same mirrored shape for audio, reusing task
 * 5's three routes (full receipt
 * docs/rolepod/tasks/2026-12-07-m4-voice/task-05.md):
 * - Per-scene "Generate audio"/"Regenerate" button: `POST .../scenes/run`
 *   body `{ stages: ["audio"], ids: [scene.id] }` -- a per-scene call
 *   (owner's choice per this task's Change line) rather than the board-wide
 *   "Generate images" button's shape, since a freshly-added scene with no
 *   audio yet needs a first-generation control before any `AUDIO` asset or
 *   `audioStatus` exists for it.
 * - `<audio controls src="/api/projects/:id/assets/:assetId">` for the
 *   latest (or selected) `AUDIO` take, same 307-redirect-to-presigned-URL
 *   contract the image `<img>` tags already rely on.
 * - The scene's `SUBTITLE` asset's text, fetched once via the same
 *   asset-serving route (plain `fetch().text()`, not re-presigned per
 *   keystroke, since an SRT file is small plain text) and cached per
 *   `assetId` in state -- never refetched unless the asset id changes.
 * - Per-scene retry with an optional voiceover edit: `POST
 *   .../audio/retry` body `{ editVoiceover? }` (task-05's route).
 * - Per-scene upload fallback: presign -> direct `PUT`, same pattern as the
 *   image upload but no client-side dimension measurement (audio has none).
 * - Per-scene select-a-take control among `AUDIO` assets (shown once more
 *   than one exists): `POST .../audio/select` body `{ assetId }`
 *   (task-05's route).
 *
 * Task 5 (M5 Video) adds the same mirrored shape again for clips, reusing
 * Task 4's three routes:
 * - Per-scene "Generate clip"/"Regenerate" button: `POST .../scenes/run`
 *   body `{ stages: ["clip"], ids: [scene.id], force: clipTakes.length > 0
 *   }` -- `force` sent from the start this time (the M4 track-end review
 *   had to catch and fix "Regenerate audio" silently no-op'ing without
 *   it).
 * - `<video controls src="/api/projects/:id/assets/:assetId">` for the
 *   selected/latest `CLIP` take, same 307-redirect-to-presigned-URL
 *   contract as the `<img>`/`<audio>` tags.
 * - Per-scene retry: `POST .../clip/retry`, no body (task-04's route takes
 *   none -- a clip retry is just "try again").
 * - Per-scene upload fallback: presign -> direct `PUT`, same two-step
 *   pattern as the audio upload (no client-side dimension measurement).
 * - Per-scene select-a-take control among `CLIP` assets (shown once more
 *   than one exists): `POST .../clip/select` body `{ assetId }`.
 */

interface SceneTake {
  subClipId?: string | null;
  id: string;
  kind: string;
  version: number;
  source: string;
  storageKey: string;
  /** Which model/engine actually generated this specific take (e.g.
   * "gemini", "openai", "cloudflare", "myanmar_tts", "edge", "hf_space"),
   * read from the worker's own `Asset.params.provider`. Null for an older
   * take persisted before this labelling existed, or an uploaded/manual one. */
  provider: string | null;
}

/** Short, human-facing label for a take's `provider` id (which may carry a
 * `name:credentialId` suffix for DB-credential-backed providers -- see
 * imageProviders.ts/videoProviders.ts's own `wrapCredential` id scheme).
 * Falls back to the raw id for anything not explicitly named here, so a
 * new provider is never silently unlabelled. */
function providerDisplayName(provider: string | null): string | null {
  if (!provider) return null;
  const name = provider.split(":")[0] ?? provider;
  const labels: Record<string, string> = {
    gemini: "Gemini",
    openai: "OpenAI",
    "openai-image": "OpenAI",
    cloudflare: "Cloudflare",
    myanmar_tts: "MyanmarTTS",
    edge: "edge-tts",
    hf_space: "Hugging Face",
    fal: "fal.ai",
    replicate: "Replicate",
    meta_muse: "Meta Muse",
    mock: "Mock (dev)",
  };
  return labels[name] ?? name;
}

interface SceneCard {
  id: string;
  index: number;
  voiceover: string;
  imagePrompt: string;
  motionPrompt: string;
  durationSec: number;
  camera: string | null;
  onScreenText: string | null;
  speakerName?: string | null;
  imageStatus?: string;
  selectedImageId?: string | null;
  audioStatus?: string;
  selectedAudioId?: string | null;
  clipStatus?: string;
  selectedClipId?: string | null;
  subClips?: Array<{
    id: string;
    order: number;
    durationSec: number;
    motionPrompt: string;
    camera: string;
    imageSource: "SCENE_IMAGE" | "FRESH" | "MUSE_DIRECT";
    imagePrompt: string | null;
    imageStatus: string | null;
    selectedImageId: string | null;
    clipStatus: string;
    selectedClipId: string | null;
  }>;
  imageErrorCode?: string | null;
  imageErrorMessage?: string | null;
  imageRetryAfterSec?: number | null;
  audioErrorCode?: string | null;
  audioErrorMessage?: string | null;
  audioRetryAfterSec?: number | null;
  clipErrorCode?: string | null;
  clipErrorMessage?: string | null;
  clipRetryAfterSec?: number | null;
  assets?: SceneTake[];
}

interface EstimateResponse {
  costUsd: number;
  timeSeconds: number;
}

interface SceneScriptProgress {
  completedScenes: number;
  totalScenes: number;
  fromScene: number;
  toScene: number;
  phase: string;
}

interface SceneScriptJobSnapshot {
  id: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  progress: SceneScriptProgress | null;
  sceneCount: number;
}

interface VideoQuotaAccountSnapshot {
  label: string;
  status: string;
  dailyGpuAllowance: number | null;
  remainingGpuSeconds: number | null;
  remainingRuns: number | null;
  gpuResetAt: string | null;
  runResetAt: string | null;
  resetAt: string | null;
  quotaCheckError: string | null;
}

type RegeneratableStage = "audio" | "image" | "clip";

async function fetchWithConcurrencyRetry(
  url: string,
  init: RequestInit,
  onCountdown: (seconds: number | null) => void,
): Promise<Response> {
  for (let retry = 0; ; retry += 1) {
    const response = await fetch(url, init);
    if (response.status !== 429) return response;
    const data = await response.clone().json().catch(() => null) as ApiErrorDetails | null;
    if (data?.error !== "RATE_LIMITED" || data.reason !== "concurrent_pipelines" || retry >= 10) return response;

    const waitSeconds = Math.min(60, Math.max(5, data.retryAfterSeconds ?? 30));
    for (let remaining = waitSeconds; remaining > 0; remaining -= 1) {
      onCountdown(remaining);
      await new Promise((resolve) => window.setTimeout(resolve, 1000));
    }
    onCountdown(null);
  }
}

interface SceneBoardProps {
  projectId: string;
  initialStatus: string;
  initialScenes: SceneCard[];
  /** False hides nothing but adds a banner: every "Generate images" click
   * silently no-ops (apps/worker/src/processors/sceneImage.ts's
   * CHARACTER_NOT_LOCKED skip) until every character is locked, and that
   * failure mode is otherwise invisible from this page. */
  allCharactersLocked: boolean;
  hasObjects: boolean;
  initialScriptJob: SceneScriptJobSnapshot | null;
  initialScriptStyle: string | null;
  languageCode: string;
  storytellingV2: boolean;
  videoQuotaAccounts: VideoQuotaAccountSnapshot[];
  initialImageProvider: string;
  projectVersion: number;
}

export function SceneBoard({ projectId, initialStatus, initialScenes, allCharactersLocked, hasObjects, initialScriptJob, initialScriptStyle, languageCode, storytellingV2, videoQuotaAccounts, initialImageProvider, projectVersion }: SceneBoardProps) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [scenes, setScenes] = useState<SceneCard[]>(initialScenes);
  const [imageProvider, setImageProvider] = useState(initialImageProvider);
  const [imageProviderVersion, setImageProviderVersion] = useState(projectVersion);
  const [imageProviderSaving, setImageProviderSaving] = useState(false);
  const [estimate, setEstimate] = useState<EstimateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rateLimitCountdown, setRateLimitCountdown] = useState<number | null>(null);
  const [approving, setApproving] = useState(false);
  const [regeneratingScript, setRegeneratingScript] = useState(false);
  const [scriptJob, setScriptJob] = useState<SceneScriptJobSnapshot | null>(initialScriptJob);
  const [scriptStyle, setScriptStyle] = useState<ScriptStyleId>(() => scriptStyleSchema.safeParse(initialScriptStyle).data ?? "conversation");
  const [scriptProgress, setScriptProgress] = useState<SceneScriptProgress | null>(initialScriptJob?.progress ?? null);
  const [generating, setGenerating] = useState(false);
  const [generatingAll, setGeneratingAll] = useState(false);
  const [regeneratingStage, setRegeneratingStage] = useState<RegeneratableStage | null>(null);
  const [regeneratingFallbacks, setRegeneratingFallbacks] = useState(false);
  // True while a "Generate everything" run is in flight: the SSE handler
  // below uses it to auto-fire the "clip" stage for a scene the moment that
  // scene's own image succeeds (clips can't start before their image is
  // ready -- apps/worker/src/processors/videoClip.ts's own
  // SCENE_IMAGE_NOT_READY skip -- so "simultaneous" here means "images and
  // audio start together, clips follow each scene's image automatically"
  // rather than one combined call that would silently skip every clip).
  // A plain boolean ref, not state: the SSE handler reads it from a closure
  // that's set up once per mount, so a `let` captured by `useState`'s value
  // would go stale after the first render.
  const autoChainClipsRef = useRef(false);
  // Tracks which scenes have had their dependent clip request queued during
  // this run. It prevents duplicate image events from enqueueing duplicate
  // clips and lets the chain end after every image/clip reaches a terminal state.
  const clipChainRequestedRef = useRef(new Set<string>());
  // Keeps the long-lived SSE subscription below out of its dependency
  // array (so it doesn't tear down and reconnect on every router.refresh()
  // -- those happen often during a generate run) while still reading
  // current scene data for the FAILED error message.
  const scenesRef = useRef(scenes);
  useEffect(() => {
    scenesRef.current = scenes;
  }, [scenes]);

  // Bug fix: this board seeds `status`/`scenes` from props at mount and
  // never re-syncs them. Every mutation here calls `router.refresh()`,
  // which re-runs the server component and passes fresh `initialStatus`/
  // `initialScenes` props -- but a plain `useState(initialScenes)` only
  // reads its argument on the very first render, so none of those refreshes
  // were ever reaching the screen: image/audio/clip status, new takes, and
  // (the empty-board case below) newly-created scenes all looked frozen no
  // matter how long the real job behind them ran. This is almost certainly
  // the actual root cause of "I click a button and nothing happens" for
  // every generate/retry/select action on this page.
  useEffect(() => {
    setScenes(initialScenes);
  }, [initialScenes]);
  useEffect(() => {
    setStatus(initialStatus);
  }, [initialStatus]);
  useEffect(() => {
    setScriptJob(initialScriptJob);
    setScriptProgress(initialScriptJob?.progress ?? null);
    if (initialScriptJob?.status === "FAILED") {
      setError(initialScriptJob.errorMessage || "Scene script generation failed. You can retry it.");
    }
  }, [initialScriptJob]);
  useEffect(() => {
    setScriptStyle(scriptStyleSchema.safeParse(initialScriptStyle).data ?? "conversation");
  }, [initialScriptStyle]);

  // Bug fix: landing here (e.g. via the new "Continue to scene review"
  // link on /characters) while the SCENE_SCRIPT job that creates these
  // rows is still running rendered a permanently empty board -- no scene
  // list, no "Generate images" button (both gated on `scenes.length > 0`),
  // no error, nothing. The SSE effect below already listens for
  // SCENE_IMAGE/TTS/VIDEO_CLIP; it now also refreshes on SCENE_SCRIPT, and
  // this polls as a fallback for the same race StoryReview.tsx's approve
  // flow had (a fast job finishing before the EventSource subscription
  // even attaches).
  useEffect(() => {
    if (scenes.length > 0) return;
    const interval = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(interval);
  }, [scenes.length, router]);

  const hasQueuedWork = scenes.some((scene) =>
    [scene.imageStatus, scene.audioStatus, ...((scene.subClips ?? []).flatMap((subClip) => [subClip.imageStatus, subClip.clipStatus]))].some((value) =>
      value === "QUEUED" || value === "RUNNING",
    ),
  );
  useEffect(() => {
    if (!hasQueuedWork) return;
    const interval = setInterval(() => router.refresh(), 1800);
    return () => clearInterval(interval);
  }, [hasQueuedWork, router]);

  const fetchEstimate = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/estimate`);
    if (!res.ok) return;
    const data = (await res.json()) as EstimateResponse;
    setEstimate(data);
  }, [projectId]);

  useEffect(() => {
    void fetchEstimate();
  }, [fetchEstimate, status]);

  // Project-wide SSE refresh, same convention as `CharacterBoard.tsx`.
  // SCENE_IMAGE/TTS/VIDEO_CLIP messages DO carry the job's own `sceneId`
  // (apps/worker/src/processors/sceneImage.ts, ttsFitCheck.ts, videoClip.ts
  // each call `publisher.publishJobProgress({ ..., sceneId })`, and
  // `JobProgressMessage`'s `[key: string]: unknown` index signature passes
  // it straight through the Redis/SSE pipe) -- used below to auto-fire the
  // clip stage for exactly the scene whose image just became ready, and to
  // name which scene failed in the error banner.
  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (event) => {
      let message: {
        type?: string;
        status?: string;
        sceneId?: string;
        subClipId?: string | null;
        progress?: SceneScriptProgress;
        errorCode?: string;
        errorMessage?: string;
        retryAfterSec?: number;
      };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (
        message.type !== "SCENE_IMAGE" &&
        message.type !== "TTS" &&
        message.type !== "VIDEO_CLIP" &&
        // The empty-board case above: scenes don't exist until this job
        // succeeds, so its own SUCCEEDED/FAILED message has to refresh the
        // board too, not just the per-asset job types.
        message.type !== "SCENE_SCRIPT"
      )
        return;

      if (message.type === "SCENE_SCRIPT" && message.progress) {
        setScriptProgress(message.progress);
        setScriptJob((current) => current ? { ...current, status: "RUNNING", progress: message.progress! } : current);
      }

      if (message.status === "SUCCEEDED" && message.type === "SCENE_IMAGE" && autoChainClipsRef.current && message.sceneId) {
        const sceneId = message.sceneId;
        const scene = scenesRef.current.find((item) => item.id === sceneId);
        const eligible = message.subClipId
          ? scene?.subClips?.filter((subClip) => subClip.id === message.subClipId).map((subClip) => subClip.id) ?? []
          : scene?.subClips?.filter((subClip) => subClip.imageSource === "SCENE_IMAGE").map((subClip) => subClip.id) ?? [];
        const pending = eligible.filter((id) => !clipChainRequestedRef.current.has(id));
        if (pending.length > 0) {
          for (const id of pending) clipChainRequestedRef.current.add(id);
          void (async () => {
            const res = await fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/run`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              // A script/image regeneration leaves an old successful clip job
              // under the base idempotency key. Force a new clip for this new
              // image instead of reusing that completed job and leaving the
              // scene visibly STALE.
              body: JSON.stringify({ stages: ["clip"], ids: [sceneId], subClipIds: pending, force: true }),
            }, setRateLimitCountdown);
            if (!res.ok) {
              const data = await res.json().catch(() => null) as ApiErrorDetails | null;
              setError(describeApiError(data, res.status));
              return;
            }
            router.refresh();
          })().catch(() => setError("Network error while queuing a scene clip."));
        }
      }

      if (message.status === "FAILED") {
        if (message.type === "SCENE_SCRIPT") {
          setRegeneratingScript(false);
          setScriptJob((current) => current ? { ...current, status: "FAILED" } : current);
          setStatus("SCENES_READY");
          setError("The script could not be regenerated. Your previous scenes and media are unchanged; please try again.");
        } else {
          const stage = message.type === "SCENE_IMAGE" ? "image" : message.type === "TTS" ? "voiceover" : "motion clip";
          const sceneNumber = scenesRef.current.find((s) => s.id === message.sceneId)?.index;
          const detail = describeProviderFailure(stage, message.errorCode, message.errorMessage, message.retryAfterSec);
          setError(`${sceneNumber ? `Scene ${sceneNumber}: ` : ""}${detail}`);
        }
      }

      if (message.type === "SCENE_SCRIPT" && message.status === "SUCCEEDED") {
        setRegeneratingScript(false);
        setScriptJob((current) => current ? { ...current, status: "SUCCEEDED" } : current);
        setStatus("SCENES_READY");
        setError(null);
      }

      if (message.status === "SUCCEEDED" || message.status === "FAILED") {
        router.refresh();
      }
    };

    return () => {
      source.close();
    };
  }, [projectId, router]);

  async function handleApproveScenes() {
    setError(null);
    setApproving(true);
    try {
      const res = await fetch(`/projects/${projectId}/scenes/approve`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(describeApiError(data, res.status));
        return;
      }
      setStatus("SCENES_READY");
    } catch {
      setError("Network error — please try again.");
    } finally {
      setApproving(false);
    }
  }

  async function handleGenerateImages() {
    setError(null);
    // Scope this to scenes that still need an image, not every scene in the
    // project -- `force: true` bypasses the server's own idempotency-key
    // dedupe (needed to retry a FAILED scene), so sending every scene's id
    // would also blow away already-SUCCEEDED images (and, via the auto-chain
    // below, their already-successful motion clips too) on every click.
    const imageTargets = scenes.flatMap((scene) => (scene.subClips ?? []).filter((subClip) =>
      // A MUSE_DIRECT sub-clip never has (or needs) an image: no SCENE_IMAGE
      // job should ever be queued for it (spec Desired behavior §2).
      subClip.imageSource === "MUSE_DIRECT" ? false : subClip.imageSource === "SCENE_IMAGE" ? scene.imageStatus !== "SUCCEEDED" : subClip.imageStatus !== "SUCCEEDED",
    ).map((subClip) => subClip.id));
    if (imageTargets.length === 0) return;
    setGenerating(true);
    autoChainClipsRef.current = true;
    clipChainRequestedRef.current = new Set<string>();
    try {
      const res = await fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stages: ["image"], subClipIds: imageTargets, force: true }),
      }, setRateLimitCountdown);
      if (!res.ok) {
        const data = await res.json().catch(() => null) as ApiErrorDetails | null;
        setError(describeApiError(data, res.status));
        autoChainClipsRef.current = false;
        return;
      }
      const queued = await res.clone().json().catch(() => null) as {
        jobs?: { sceneId?: string | null; subClipId?: string | null; type?: string }[];
      } | null;
      const queuedImageIds = new Set((queued?.jobs ?? [])
        .filter((job) => job.type === "SCENE_IMAGE" && job.sceneId && !job.subClipId)
        .map((job) => job.sceneId as string));
      const queuedFreshIds = new Set((queued?.jobs ?? []).filter((job) => job.type === "SCENE_IMAGE" && job.subClipId).map((job) => job.subClipId as string));
      setScenes((current) => current.map((scene) => ({
        ...scene,
        ...(queuedImageIds.has(scene.id) ? { imageStatus: "QUEUED", clipStatus: "STALE" } : {}),
        subClips: scene.subClips?.map((subClip) => queuedFreshIds.has(subClip.id) ? { ...subClip, imageStatus: "QUEUED" } : subClip),
      })));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error — please try again.");
      autoChainClipsRef.current = false;
    } finally {
      setGenerating(false);
    }
  }

  async function handleImageProviderChange(next: string) {
    const previous = imageProvider;
    setImageProvider(next);
    setImageProviderSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageProvider: next, version: imageProviderVersion }),
      });
      if (!res.ok) {
        setImageProvider(previous);
        const data = await res.json().catch(() => null) as ApiErrorDetails | null;
        setError(describeApiError(data, res.status));
        return;
      }
      const data = (await res.json()) as { project: { version: number } };
      setImageProviderVersion(data.project.version);
    } catch {
      setImageProvider(previous);
      setError("Network error while saving the image model choice — please try again.");
    } finally {
      setImageProviderSaving(false);
    }
  }

  async function handleRegenerateAll(stage: RegeneratableStage) {
    const labels: Record<RegeneratableStage, string> = {
      audio: "voiceovers",
      image: "images (motion clips will follow each finished image)",
      clip: "motion clips",
    };
    if (!window.confirm(`Regenerate all ${labels[stage]} for this project? This creates new media and may use provider quota.`)) return;

    setError(null);
    setRegeneratingStage(stage);
    if (stage === "image") {
      autoChainClipsRef.current = true;
      clipChainRequestedRef.current = new Set<string>();
    }
    try {
      const res = await fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stages: [stage], force: true }),
      }, setRateLimitCountdown);
      if (!res.ok) {
        const data = await res.json().catch(() => null) as ApiErrorDetails | null;
        setError(describeApiError(data, res.status));
        if (stage === "image") autoChainClipsRef.current = false;
        return;
      }
      router.refresh();
    } catch {
      setError("Network error — please try again.");
      if (stage === "image") autoChainClipsRef.current = false;
    } finally {
      setRegeneratingStage(null);
    }
  }

  async function handleRegenerateScript() {
    const confirmed = window.confirm(
      "Rewrite the script and scene prompts? Existing selected images, voiceovers, clips, and the editor timeline will be marked out of date; you can regenerate them afterward.",
    );
    if (!confirmed) return;
    setError(null);
    setRegeneratingScript(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true, tone: scriptStyle }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(describeApiError(data, res.status));
        setRegeneratingScript(false);
        return;
      }
      setStatus("GENERATING");
    } catch {
      setRegeneratingScript(false);
      setError("Network error — please try again.");
    }
  }

  async function handleRetrySceneScript() {
    setError(null);
    setRegeneratingScript(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false, tone: scriptStyle }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(describeApiError(data, res.status));
        setRegeneratingScript(false);
        return;
      }
      if (data?.job) {
        setScriptJob({
          ...data.job,
          progress: null,
          sceneCount: initialScriptJob?.sceneCount ?? 0,
        });
      }
      setScriptProgress(null);
      router.refresh();
    } catch {
      setError("Network error while retrying scene generation.");
      setRegeneratingScript(false);
    }
  }

  // "Generate everything": images and voiceovers start together (they're
  // independent of each other), and each scene's clip auto-starts the
  // moment that scene's own image finishes (clips can't run before their
  // image is ready -- see autoChainClipsRef's own comment above). Turning
  // autoChainClipsRef off once every scene reaches a terminal clip state
  // (SUCCEEDED/FAILED/no clip needed) avoids auto-firing clips forever on
  // a board you've come back to after everything already finished.
  async function handleGenerateEverything() {
    setError(null);
    // Scope image/audio each to scenes that still need THAT stage, not every
    // scene in the project. `force: true` bypasses the server's own
    // idempotency-key dedupe (needed to retry a FAILED scene after a script
    // regeneration), so a shared `ids` list across both stages would either
    // miss a scene that only needs one of them, or -- if left unscoped
    // entirely -- blow away already-SUCCEEDED images/audio (and, via the
    // auto-chain below, their already-successful motion clips too) on every
    // click, which is what "Generate everything" clicked a second time after
    // a partial failure used to do.
    const imageTargets = scenes.flatMap((scene) => (scene.subClips ?? []).filter((subClip) =>
      // Same MUSE_DIRECT exclusion as handleGenerateImages above: it never
      // has an image step, so it must never be queued as a SCENE_IMAGE job.
      subClip.imageSource === "MUSE_DIRECT" ? false : subClip.imageSource === "SCENE_IMAGE" ? scene.imageStatus !== "SUCCEEDED" : subClip.imageStatus !== "SUCCEEDED",
    ).map((subClip) => subClip.id));
    const audioIds = scenes.filter((s) => s.audioStatus !== "SUCCEEDED").map((s) => s.id);
    if (imageTargets.length === 0 && audioIds.length === 0) return;
    setGeneratingAll(true);
    autoChainClipsRef.current = true;
    clipChainRequestedRef.current = new Set<string>();
    try {
      const requests = [
        imageTargets.length > 0
          ? fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/run`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ stages: ["image"], subClipIds: imageTargets, force: true }),
            }, setRateLimitCountdown)
          : null,
        audioIds.length > 0
          ? fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/run`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ stages: ["audio"], ids: audioIds, force: true }),
            }, setRateLimitCountdown)
          : null,
      ];
      const [imageRes, audioRes] = await Promise.all(requests);
      const failedRes = [imageRes, audioRes].find((r) => r && !r.ok);
      if (failedRes) {
        const data = await failedRes.json().catch(() => null) as ApiErrorDetails | null;
        setError(describeApiError(data, failedRes.status));
        autoChainClipsRef.current = false;
        return;
      }

      const queuedJobs: { sceneId?: string | null; subClipId?: string | null; type?: string }[] = [];
      for (const r of [imageRes, audioRes]) {
        if (!r) continue;
        const data = await r.clone().json().catch(() => null) as { jobs?: typeof queuedJobs } | null;
        queuedJobs.push(...(data?.jobs ?? []));
      }
      setScenes((current) => current.map((scene) => {
        const imageQueued = queuedJobs.some((job) => job.sceneId === scene.id && job.type === "SCENE_IMAGE" && !job.subClipId);
        const audioQueued = queuedJobs.some((job) => job.sceneId === scene.id && job.type === "TTS");
        return {
          ...scene,
          ...(imageQueued ? { imageStatus: "QUEUED", clipStatus: "STALE" } : {}),
          ...(audioQueued ? { audioStatus: "QUEUED" } : {}),
          subClips: scene.subClips?.map((subClip) => queuedJobs.some((job) => job.subClipId === subClip.id && job.type === "SCENE_IMAGE")
            ? { ...subClip, imageStatus: "QUEUED" }
            : subClip),
        };
      }));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error — please try again.");
      autoChainClipsRef.current = false;
    } finally {
      setGeneratingAll(false);
    }
  }

  const imagesDone = scenes.filter((s) => s.imageStatus === "SUCCEEDED").length;
  const audioDone = scenes.filter((s) => s.audioStatus === "SUCCEEDED").length;
  const subClips = scenes.flatMap((scene) => scene.subClips ?? []);
  const clipsDone = subClips.filter((subClip) => subClip.clipStatus === "SUCCEEDED").length;
  const fallbackClipCount = scenes.reduce((count, scene) => count + (scene.subClips ?? []).filter((subClip) =>
    scene.assets?.some((asset) => asset.id === subClip.selectedClipId && asset.subClipId === subClip.id && asset.kind === "CLIP" && asset.source === "FALLBACK"),
  ).length, 0);
  const knownQuotaResets = videoQuotaAccounts
    .filter((account) => account.status === "QUOTA_EXHAUSTED")
    .map((account) => account.resetAt)
    .filter((reset): reset is string => reset !== null)
    .map((reset) => new Date(reset).getTime())
    .filter(Number.isFinite);
  const automaticMotionRetryAt = knownQuotaResets.length > 0
    ? new Date(Math.max(...knownQuotaResets) + 60_000)
    : null;
  const freshImages = subClips.filter((subClip) => subClip.imageSource === "FRESH");
  const freshImagesDone = freshImages.filter((subClip) => subClip.imageStatus === "SUCCEEDED").length;
  const anyFailed = scenes.some((s) => s.imageStatus === "FAILED" || s.audioStatus === "FAILED" || s.subClips?.some((subClip) => subClip.imageStatus === "FAILED" || subClip.clipStatus === "FAILED"));
  const everythingDone = scenes.length > 0 && imagesDone === scenes.length && audioDone === scenes.length && clipsDone === subClips.length && freshImagesDone === freshImages.length;
  const totalStageCount = scenes.length * 2 + subClips.length + freshImages.length;
  const completedStageCount = imagesDone + audioDone + clipsDone + freshImagesDone;
  const savedImageScenes = scenes.filter((s) => s.assets?.some((a) => a.kind === "SCENE_IMAGE")).length;
  const savedAudioScenes = scenes.filter((s) => s.assets?.some((a) => a.kind === "AUDIO")).length;
  const savedClipScenes = subClips.filter((subClip) => scenes.some((scene) => scene.assets?.some((a) => a.kind === "CLIP" && a.subClipId === subClip.id))).length;
  const hasReusableStaleTakes = scenes.some((s) =>
    (s.imageStatus === "STALE" && (s.assets?.some((a) => a.kind === "SCENE_IMAGE") ?? false)) ||
    (s.audioStatus === "STALE" && (s.assets?.some((a) => a.kind === "AUDIO") ?? false)) ||
    (s.subClips?.some((subClip) => subClip.clipStatus === "STALE" && s.assets?.some((a) => a.kind === "CLIP" && a.subClipId === subClip.id)) ?? false),
  );

  useEffect(() => {
    if (scenes.length === 0) return;
    const imagesTerminal = scenes.every((scene) =>
      [scene.imageStatus, ...(scene.subClips ?? []).filter((subClip) => subClip.imageSource === "FRESH").map((subClip) => subClip.imageStatus)]
        .every((status) => status === "SUCCEEDED" || status === "FAILED"),
    );
    if (!imagesTerminal) return;
    const requestedClipsTerminal = [...clipChainRequestedRef.current].every((id) => {
      const subClip = scenes.flatMap((scene) => scene.subClips ?? []).find((item) => item.id === id);
      return subClip?.clipStatus === "SUCCEEDED" || subClip?.clipStatus === "FAILED";
    });
    if (requestedClipsTerminal) autoChainClipsRef.current = false;
  }, [scenes]);

  return (
    <section className="scene-board">
      <ScriptStylePicker
        value={scriptStyle}
        onChange={setScriptStyle}
        languageCode={languageCode}
        storytellingV2={storytellingV2}
        disabled={regeneratingScript || scriptJob?.status === "QUEUED" || scriptJob?.status === "RUNNING"}
      />
      {error && !(scenes.length === 0 && scriptJob?.status === "FAILED") && <p className="notice notice-error" role="alert">{error}</p>}
      {rateLimitCountdown !== null && (
        <p className="notice notice-info" role="status" aria-live="polite">
          StoryReel’s simultaneous-project limit is full. This is not an API token or image-credit error. Retrying automatically in {rateLimitCountdown}s…
        </p>
      )}

      {estimate && (
        <p className="scene-estimate">
          Estimated project cost: ${estimate.costUsd.toFixed(2)} · Media estimate: {estimate.timeSeconds}s for images and clips
        </p>
      )}

      {scenes.length === 0 && (
        <div className={`scene-script-card ${scriptJob?.status === "FAILED" ? "is-failed" : ""}`} role="status" aria-live="polite">
          <div className="scene-script-icon" aria-hidden="true">{scriptJob?.status === "FAILED" ? "!" : scriptJob?.status === "QUEUED" || scriptJob?.status === "RUNNING" ? <span className="spinner" /> : "✦"}</div>
          <div className="scene-script-content">
            <div className="scene-script-title-row">
              <div>
                <p className="eyebrow">Scene script</p>
                <h2>{scriptJob?.status === "FAILED" ? "Scene generation stopped" : scriptJob?.status === "QUEUED" || scriptJob?.status === "RUNNING" ? "Writing your scenes" : "Prepare scenes from your story"}</h2>
              </div>
              <span className={`story-job-pill ${scriptJob?.status === "FAILED" ? "is-failed" : scriptJob?.status === "RUNNING" ? "is-running" : ""}`}>{scriptJob?.status ?? "Not started"}</span>
            </div>
            <p className="scene-script-description">
              {scriptJob?.status === "QUEUED" ? "Your scene plan is waiting for a worker." : scriptJob?.status === "RUNNING" ? "The AI is writing the scene-by-scene narration and visual prompts. A long script may take a couple of minutes." : scriptJob?.status === "FAILED" ? "The scene script could not be completed. The saved error is shown below so you can retry." : "This creates your narration, scene descriptions, image prompts, and motion directions."}
            </p>
            {(scriptJob?.status === "QUEUED" || scriptJob?.status === "RUNNING") && (
              <>
                <div className="scene-script-progress-track"><span className={scriptJob.status === "QUEUED" || !scriptProgress || scriptProgress.phase === "writing" ? "is-indeterminate" : ""} style={scriptProgress?.phase === "complete" ? { width: `${Math.max(6, (scriptProgress.completedScenes / Math.max(1, scriptProgress.totalScenes)) * 100)}%` } : undefined} /></div>
                <div className="scene-script-progress-meta">
                  <span>{scriptProgress ? scriptProgress.phase === "complete" ? `Prepared ${scriptProgress.completedScenes} of ${scriptProgress.totalScenes} scenes` : `Writing scenes ${scriptProgress.fromScene}–${scriptProgress.toScene} of ${scriptProgress.totalScenes}` : `Preparing ${scriptJob.sceneCount} scenes`}</span>
                  <span>Updates automatically</span>
                </div>
              </>
            )}
            {scriptJob?.status === "FAILED" && (
              <div className="story-job-error" role="alert">
                <strong>What happened</strong>
                <p>{scriptJob.errorMessage || error || "The worker stopped before the scene script was saved."}</p>
                {scriptJob.errorCode && <small>Error code: {scriptJob.errorCode}</small>}
              </div>
            )}
            {scriptJob?.status === "FAILED" || !scriptJob ? (
              <button className="button button-primary" type="button" onClick={handleRetrySceneScript} disabled={regeneratingScript}>
                {regeneratingScript ? <><span className="spinner" /> Starting…</> : scriptJob?.status === "FAILED" ? "Retry scene generation" : "Generate scene script"}
              </button>
            ) : null}
          </div>
        </div>
      )}

      {scenes.length > 0 && !allCharactersLocked && (
        <p className="notice notice-error" role="alert">
          {hasObjects ? "One or more characters or objects aren't locked yet, so image generation will silently do nothing for scenes that use them." : "One or more characters aren't locked yet, so image generation will silently do nothing for scenes that use them."} <a href={`/projects/${projectId}/characters`}>Go lock them first →</a>
        </p>
      )}

      {fallbackClipCount > 0 && (
        <div className="notice notice-warning" role="status">
          <strong>{fallbackClipCount} motion clips are pan/zoom fallbacks.</strong>
          <p>The video provider could not make AI motion for those clips, so StoryReel used a still-image movement fallback. Hugging Face reports GPU quota per account, even when all accounts use the same Space; cloning the Space would not add quota.</p>
          <p>StoryReel has queued one automatic retry for each fallback clip{automaticMotionRetryAt ? ` after ${automaticMotionRetryAt.toLocaleString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone})` : " once the listed account quotas reset"}. The fallback remains selected until a generated motion clip succeeds.</p>
          <button className="button button-secondary" type="button" disabled={regeneratingFallbacks} onClick={() => void (async () => {
            if (!window.confirm(`Generate again all ${fallbackClipCount} fallback clips? This may use video provider quota.`)) return;
            setRegeneratingFallbacks(true);
            try {
              const res = await fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/run`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ stages: ["clip"], force: true, fallbackOnly: true }),
              }, setRateLimitCountdown);
              if (!res.ok) setError(describeApiError(await res.json().catch(() => null), res.status));
              else router.refresh();
            } catch { setError("Network error while retrying fallback clips."); }
            finally { setRegeneratingFallbacks(false); }
          })()}>
            {regeneratingFallbacks ? "Queuing…" : `Generate again all fallback clips (${fallbackClipCount})`}
          </button>
          {videoQuotaAccounts.length > 0 ? (
            <ul className="quota-account-list">
              {videoQuotaAccounts.map((account) => {
                const exhausted = account.status === "QUOTA_EXHAUSTED";
                const reset = account.resetAt ?? account.gpuResetAt ?? account.runResetAt;
                return (
                  <li key={account.label}>
                    <strong>{account.label}:</strong>{" "}
                    {account.quotaCheckError === "HF_QUOTA_PERMISSION_REQUIRED"
                      ? "quota details unavailable; this token needs Hugging Face billing usage read permission."
                      : account.remainingGpuSeconds !== null
                        ? `${Math.floor(account.remainingGpuSeconds)} of ${account.dailyGpuAllowance ?? "unknown"} daily GPU seconds and ${account.remainingRuns ?? "unknown"} runs remaining.`
                        : `status ${account.status.toLowerCase().replaceAll("_", " ")}.`}{" "}
                    {exhausted
                      ? reset
                        ? `Retry after ${new Date(reset).toLocaleString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`
                        : "Hugging Face has not supplied a reset time yet."
                      : account.remainingGpuSeconds !== null && account.remainingGpuSeconds < 60
                        ? `Current allowance is low; next reset ${reset ? new Date(reset).toLocaleString() : "time not reported"}.`
                        : "Available to try now."}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>Hugging Face did not report an exact reset time. Retry the motion clips when account quota becomes available.</p>
          )}
        </div>
      )}

      {scenes.length > 0 && (
        <div className="scene-progress-card" aria-live="polite">
          <div className="scene-progress-copy">
            <strong>{hasQueuedWork ? "Your scenes are being made" : everythingDone ? "Your scenes are ready" : "Scene generation progress"}</strong>
            <span>{completedStageCount} of {totalStageCount} steps complete</span>
          </div>
          <progress className="scene-progress-bar" value={completedStageCount} max={totalStageCount} aria-label="Scene generation progress" />
          <div className="scene-progress-counts">
            <span>Images {imagesDone}/{scenes.length}</span>
            <span>Voiceovers {audioDone}/{scenes.length}</span>
            <span>Motion clips {clipsDone}/{subClips.length}</span>
            {freshImages.length > 0 && <span>Fresh images {freshImagesDone}/{freshImages.length}</span>}
          </div>
          {hasReusableStaleTakes && (
            <p className="scene-saved-takes-note">
              Saved takes are available to reuse: images {savedImageScenes}/{scenes.length}, voiceovers {savedAudioScenes}/{scenes.length}, motion clips {savedClipScenes}/{subClips.length}. A script change marked them stale; choose a saved take below to approve it for this version.
            </p>
          )}
          {autoChainClipsRef.current && clipsDone < subClips.length && <p>Motion clips start automatically after each image is ready.</p>}
        </div>
      )}

      {anyFailed && (
        <p className="notice notice-error" role="alert">
          One or more scenes failed to generate — find the ones showing "FAILED" below and click their Retry button.
          Still failing after a retry usually means a provider credential issue; check{" "}
          <a href="/admin/credentials">Credentials</a>.
        </p>
      )}

      {everythingDone && (
        <div className="notice notice-success scene-next-step">
          <span>Every scene has an image, voiceover, and motion clip. Your video is ready to edit.</span>
          <a className="button button-primary" href={`/projects/${projectId}/editor`}>Continue to editor <span aria-hidden="true">→</span></a>
        </div>
      )}

      {scenes.length > 0 && (
        <label className="field image-provider-field">
          Image model
          <select
            value={imageProvider}
            disabled={imageProviderSaving || hasQueuedWork}
            onChange={(e) => void handleImageProviderChange(e.target.value)}
          >
            <option value="auto">Auto (free Cloudflare model first, OpenAI when character consistency needs it)</option>
            <option value="openai">Always OpenAI (consistent look across every image, no free tier)</option>
            <option value="muse">Always Meta Muse (most photorealistic, best for real-human-photo likeness)</option>
          </select>
          <span className="field-hint">
            Applies to every image generated after this change — images already generated keep their original model.
            Applies to character and object reference images too, not just scenes.
            If Realistic mode still looks too illustrated, switch to Meta Muse.
          </span>
        </label>
      )}

      {scenes.length > 0 && (
        <div className="scene-toolbar">
        <button className="button button-primary" type="button" onClick={handleGenerateEverything} disabled={generatingAll || generating || hasQueuedWork || everythingDone || !allCharactersLocked}>
          {generatingAll ? "Queueing images and voiceovers…" : everythingDone ? "Everything generated" : "Generate everything (images + voiceovers, then clips)"}
        </button>
        <button className="button button-secondary" type="button" onClick={handleGenerateImages} disabled={generating || generatingAll || hasQueuedWork || !allCharactersLocked}>
          {generating ? "Generating…" : "Generate images + motion clips (no voiceover)"}
        </button>
        <button className="button button-secondary" type="button" onClick={() => void handleRegenerateScript()} disabled={regeneratingScript || generating || generatingAll || hasQueuedWork}>
          {regeneratingScript ? "Rewriting script…" : "Regenerate script"}
        </button>
        {regeneratingScript && <span className="scene-working-label"><span className="spinner" aria-hidden="true" /> Rewriting narration and scene prompts…</span>}
        {hasQueuedWork && <span className="scene-working-label"><span className="spinner" aria-hidden="true" /> Working on your scenes…</span>}
        </div>
      )}

      {scenes.length > 0 && (
        <details className="scene-bulk-tools">
          <summary>Regenerate all media by type</summary>
          <p>Each action replaces only that type. New images automatically start their own motion clip when ready.</p>
          <div className="scene-bulk-actions">
            <button className="button button-secondary" type="button" onClick={() => void handleRegenerateAll("audio")} disabled={Boolean(regeneratingStage) || hasQueuedWork}>
              {regeneratingStage === "audio" ? "Starting voiceovers…" : "Regenerate all voiceovers"}
            </button>
            <button className="button button-secondary" type="button" onClick={() => void handleRegenerateAll("image")} disabled={Boolean(regeneratingStage) || hasQueuedWork || !allCharactersLocked}>
              {regeneratingStage === "image" ? "Starting images…" : "Regenerate all images"}
            </button>
            <button className="button button-secondary" type="button" onClick={() => void handleRegenerateAll("clip")} disabled={Boolean(regeneratingStage) || hasQueuedWork}>
              {regeneratingStage === "clip" ? "Starting motion clips…" : "Regenerate all motion clips"}
            </button>
          </div>
        </details>
      )}

      {scenes.length > 0 && (
        <div className="scene-layout">
          <nav className="scene-sidenav" aria-label="Jump to scene">
            <p className="scene-sidenav-heading">Scenes</p>
            <ol className="scene-sidenav-list">
              {scenes.map((scene) => {
                const snippet = scene.voiceover?.trim() ?? "";
                const statusDotClass = (value: string | undefined) =>
                  value === "QUEUED" || value === "RUNNING" ? "status-running" : `status-${(value ?? "pending").toLowerCase()}`;
                return (
                  <li key={scene.id}>
                    <a className="scene-sidenav-item" href={`#scene-${scene.index}`}>
                      <span className="scene-sidenav-title">Scene {String(scene.index).padStart(2, "0")}</span>
                      {snippet && (
                        <span className="scene-sidenav-snippet">
                          {snippet.slice(0, 44)}
                          {snippet.length > 44 ? "…" : ""}
                        </span>
                      )}
                      <span className="scene-sidenav-dots">
                        <span className={`status-dot ${statusDotClass(scene.imageStatus)}`} title={`Image: ${scene.imageStatus ?? "PENDING"}`} />
                        <span className={`status-dot ${statusDotClass(scene.audioStatus)}`} title={`Voiceover: ${scene.audioStatus ?? "PENDING"}`} />
                        <span className={`status-dot ${statusDotClass(rollupClipStatus(scene.subClips ?? []))}`} title={`Motion clips: ${scene.subClips?.filter((subClip) => subClip.clipStatus === "SUCCEEDED").length ?? 0}/${scene.subClips?.length ?? 0}`} />
                      </span>
                    </a>
                  </li>
                );
              })}
            </ol>
          </nav>

          <ol className="scene-list">
            {scenes.map((scene) => (
              <SceneCardItem
                key={scene.id}
                projectId={projectId}
                scene={scene}
                onSaved={(updated) =>
                  setScenes((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)))
                }
                onError={setError}
                onRateLimitCountdown={setRateLimitCountdown}
                onImageGenerationStarted={(sceneId) => {
                  autoChainClipsRef.current = true;
                  const scene = scenesRef.current.find((item) => item.id === sceneId);
                  for (const subClip of scene?.subClips ?? []) clipChainRequestedRef.current.delete(subClip.id);
                }}
              />
            ))}
          </ol>
        </div>
      )}

      {status === "CHARACTERS_READY" && scenes.length > 0 && (
        <button className="button button-primary" type="button" onClick={handleApproveScenes} disabled={approving}>
          {approving ? "Approving…" : "Approve scenes"}
        </button>
      )}
    </section>
  );
}

function SceneCardItem({
  projectId,
  scene,
  onSaved,
  onError,
  onRateLimitCountdown,
  onImageGenerationStarted,
}: {
  projectId: string;
  scene: SceneCard;
  onSaved: (updated: Pick<SceneCard, "id" | "voiceover" | "imagePrompt">) => void;
  onError: (message: string | null) => void;
  onRateLimitCountdown: (seconds: number | null) => void;
  onImageGenerationStarted: (sceneId: string) => void;
}) {
  const router = useRouter();
  const [voiceover, setVoiceover] = useState(scene.voiceover);
  const [imagePrompt, setImagePrompt] = useState(scene.imagePrompt);
  const [retrying, setRetrying] = useState(false);
  const [selecting, setSelecting] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [audioGenerating, setAudioGenerating] = useState(false);
  const [audioRetrying, setAudioRetrying] = useState(false);
  const [audioSelecting, setAudioSelecting] = useState<string | null>(null);
  const [audioUploading, setAudioUploading] = useState(false);
  const audioFileInputRef = useRef<HTMLInputElement | null>(null);
  const [subtitleText, setSubtitleText] = useState<string | null>(null);
  const subtitleAssetIdRef = useRef<string | null>(null);
  // Avoids re-saving on every blur when the field didn't actually change.
  const saved = useRef({
    voiceover: scene.voiceover,
    imagePrompt: scene.imagePrompt,
  });

  // Scene script regeneration preserves scene IDs, so React keeps each card
  // mounted across router.refresh(). Refresh the editable drafts when the
  // server supplies a newly generated script; otherwise the textarea keeps
  // showing the pre-regeneration useState value indefinitely.
  useEffect(() => {
    setVoiceover(scene.voiceover);
    setImagePrompt(scene.imagePrompt);
    saved.current = {
      voiceover: scene.voiceover,
      imagePrompt: scene.imagePrompt,
      };
  }, [scene.id, scene.voiceover, scene.imagePrompt]);

  async function save() {
    const current = { voiceover, imagePrompt };
    if (
      current.voiceover === saved.current.voiceover &&
      current.imagePrompt === saved.current.imagePrompt
    ) {
      return;
    }
    const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(current),
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      scene: { id: string; voiceover: string; imagePrompt: string };
    };
    saved.current = current;
    onSaved(data.scene);
  }

  async function handleRetry() {
    onError(null);
    setRetrying(true);
    if (!scene.selectedImageId) onImageGenerationStarted(scene.id);
    try {
      // `imagePrompt` may already carry an unsaved edit the field holds;
      // this doubles as the "optionally edited prompt" the brief's Change
      // line describes for `retry`.
      const body =
        imagePrompt !== saved.current.imagePrompt ? { editPrompt: imagePrompt } : {};
      const res = await fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/${scene.id}/image/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, onRateLimitCountdown);
      if (!res.ok) {
        const data = await res.json().catch(() => null) as ApiErrorDetails | null;
        onError(describeApiError(data, res.status));
        return;
      }
      saved.current = { ...saved.current, imagePrompt };
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setRetrying(false);
    }
  }

  async function handleSelect(assetId: string) {
    onError(null);
    setSelecting(assetId);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/image/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setSelecting(null);
    }
  }

  /** Reads a `File`'s pixel dimensions via an offscreen `Image`, never the file's bytes server-side. */
  function measureImage(file: File): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("could not read image dimensions"));
      };
      img.src = url;
    });
  }

  async function handleUpload(file: File) {
    onError(null);
    setUploading(true);
    try {
      const { width, height } = await measureImage(file);
      const presignRes = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/image/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, mime: file.type || "application/octet-stream", width, height }),
      });
      if (!presignRes.ok) {
        const data = await presignRes.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${presignRes.status}`);
        return;
      }
      const { url } = (await presignRes.json()) as { url: string };

      const putRes = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!putRes.ok) {
        onError(`Upload failed: ${putRes.status}`);
        return;
      }

      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleGenerateAudio() {
    onError(null);
    setAudioGenerating(true);
    try {
      // `force: true` once a take already exists -- without it, "Regenerate
      // audio" hits `scenes/run`'s own per-scene idempotency key (unchanged
      // since the first successful generation) and silently no-ops: same
      // cached Job returned, no new Job, no new Asset, no error shown (the
      // M3 track-end review's own "Regenerate" finding for characters,
      // caught again here for audio by the M4 track-end review's spec
      // lens -- `scenes/run/route.ts` already supports `force` for exactly
      // this reason; this button just wasn't sending it).
      const res = await fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stages: ["audio"], ids: [scene.id], force: audioTakes.length > 0 }),
      }, onRateLimitCountdown);
      if (!res.ok) {
        const data = await res.json().catch(() => null) as ApiErrorDetails | null;
        onError(describeApiError(data, res.status));
        return;
      }
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setAudioGenerating(false);
    }
  }

  async function handleAudioRetry() {
    onError(null);
    setAudioRetrying(true);
    try {
      // `voiceover` may already carry an unsaved edit the field holds; this
      // doubles as the "optionally editing the voiceover text first" the
      // brief's Goal describes for audio retry.
      const body = voiceover !== saved.current.voiceover ? { editVoiceover: voiceover } : {};
      const res = await fetchWithConcurrencyRetry(`/api/projects/${projectId}/scenes/${scene.id}/audio/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, onRateLimitCountdown);
      if (!res.ok) {
        const data = await res.json().catch(() => null) as ApiErrorDetails | null;
        onError(describeApiError(data, res.status));
        return;
      }
      saved.current = { ...saved.current, voiceover };
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setAudioRetrying(false);
    }
  }

  async function handleAudioSelect(assetId: string) {
    onError(null);
    setAudioSelecting(assetId);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/audio/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setAudioSelecting(null);
    }
  }

  async function handleAudioUpload(file: File) {
    onError(null);
    setAudioUploading(true);
    try {
      const presignRes = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/audio/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, mime: file.type || "application/octet-stream" }),
      });
      if (!presignRes.ok) {
        const data = await presignRes.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${presignRes.status}`);
        return;
      }
      const { url } = (await presignRes.json()) as { url: string };

      const putRes = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!putRes.ok) {
        onError(`Upload failed: ${putRes.status}`);
        return;
      }

      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setAudioUploading(false);
      if (audioFileInputRef.current) audioFileInputRef.current.value = "";
    }
  }

  const assets = scene.assets ?? [];
  // Per §4.4 "keep the original": the processed take is the "real" preview
  // for a given version, the raw SCENE_IMAGE is only its fallback when no
  // processed variant exists yet for that version.
  const rawTakes = assets.filter((a) => a.kind === "SCENE_IMAGE" && a.subClipId == null);
  const processedByVersion = new Map(
    assets.filter((a) => a.kind === "SCENE_IMAGE_PROCESSED" && a.subClipId == null).map((a) => [a.version, a] as const),
  );
  const takes = rawTakes.map((raw) => ({ raw, preview: processedByVersion.get(raw.version) ?? raw }));

  const audioTakes = assets.filter((a) => a.kind === "AUDIO");
  const selectedAudio =
    audioTakes.find((a) => a.id === scene.selectedAudioId) ?? audioTakes[audioTakes.length - 1] ?? null;
  const subtitleAsset = assets.find((a) => a.kind === "SUBTITLE") ?? null;

  useEffect(() => {
    if (!subtitleAsset) {
      subtitleAssetIdRef.current = null;
      setSubtitleText(null);
      return;
    }
    if (subtitleAssetIdRef.current === subtitleAsset.id) return;
    subtitleAssetIdRef.current = subtitleAsset.id;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}/assets/${subtitleAsset.id}`);
        if (!res.ok) return;
        const text = await res.text();
        if (!cancelled) setSubtitleText(text);
      } catch {
        // SRT caption is supplementary; a fetch failure here leaves the
        // player and retry/select controls fully usable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, subtitleAsset]);

  return (
    <li className="scene-card" id={`scene-${scene.index}`}>
      <header className="scene-card-header">
        <div><p className="eyebrow">Scene {String(scene.index).padStart(2, "0")}</p><h2>{scene.durationSec} second scene</h2></div>
        {/* Bug fix: this used to show the scene's own (now-deprecated,
            sub-clip-1-only) camera field as if it applied to the whole
            scene -- misleading once a scene can have several sub-clips
            with different camera moves, each already labelled in its own
            SubClipPanel below. */}
        <span className="scene-shot-meta">{(scene.subClips?.length ?? 0)} clip{scene.subClips?.length === 1 ? "" : "s"}</span>
        {scene.speakerName && <span className="scene-speaker-badge">Dialogue · {scene.speakerName}</span>}
      </header>
      <div className="scene-stage-grid">
        <StageStatus label="Illustration" status={scene.imageStatus} waiting={retrying || uploading} />
        <StageStatus label="Burmese voiceover" status={scene.audioStatus} waiting={audioGenerating || audioRetrying || audioUploading} />
        <StageStatus label="Motion clips" status={rollupClipStatus(scene.subClips ?? [])} />
      </div>
      {scene.imageStatus === "FAILED" && scene.imageErrorMessage && (
        <StageError stage="image" code={scene.imageErrorCode} message={scene.imageErrorMessage} retryAfterSec={scene.imageRetryAfterSec ?? undefined} />
      )}
      {scene.audioStatus === "FAILED" && scene.audioErrorMessage && (
        <StageError stage="voiceover" code={scene.audioErrorCode} message={scene.audioErrorMessage} retryAfterSec={scene.audioRetryAfterSec ?? undefined} />
      )}
      <div className="scene-edit-fields">
      <label className="review-field">
        Voiceover
        <textarea value={voiceover} onChange={(e) => setVoiceover(e.target.value)} onBlur={save} />
      </label>
      <label className="review-field">
        Image prompt
        <textarea value={imagePrompt} onChange={(e) => setImagePrompt(e.target.value)} onBlur={save} />
      </label>
      </div>

      <section className="scene-stage-panel">
      <h3>Illustration</h3>
      <ul className="scene-media">
        {takes.map(({ raw, preview }) => {
          const isSelected = scene.selectedImageId === raw.id;
          return (
            <li className="scene-take" key={raw.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a plain <img> is fine for a presigned-redirect URL that changes per request */}
              <img className="scene-thumb" src={`/api/projects/${projectId}/assets/${preview.id}`} alt={`Scene ${scene.index} image take ${raw.version}`} title={preview.storageKey} />
              {providerDisplayName(raw.provider) && <span className="provider-label">via {providerDisplayName(raw.provider)}</span>}
              {isSelected ? <span className="status-pill status-succeeded">Selected image</span> : (
                <button className="button button-secondary button-small" type="button" onClick={() => handleSelect(raw.id)} disabled={selecting === raw.id}>
                  {selecting === raw.id ? "Selecting…" : "Use this image"}
                </button>
              )}
            </li>
          );
        })}
        {takes.length === 0 && <li className="scene-empty-media">Your scene illustration will appear here.</li>}
      </ul>
      <div className="scene-action-row">
      <button className="button button-secondary" type="button" onClick={handleRetry} disabled={retrying || scene.imageStatus === "QUEUED" || scene.imageStatus === "RUNNING"}>
        {retrying ? "Retrying…" : rawTakes.length > 0 ? "Retry" : "Generate this scene"}
      </button>
      <label className="upload-label">
        Upload replacement image
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          disabled={uploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleUpload(file);
          }}
        />
      </label>
      </div>
      </section>

      <section className="scene-stage-panel">
      <h3>Burmese voiceover</h3>
      <button className="button button-secondary" type="button" onClick={handleGenerateAudio} disabled={audioGenerating || scene.audioStatus === "QUEUED" || scene.audioStatus === "RUNNING"}>
        {audioGenerating ? "Generating…" : audioTakes.length > 0 ? "Regenerate audio" : "Generate audio"}
      </button>

      {selectedAudio && (
        <>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption -- the SRT text is rendered alongside as plain text below, not as a <track> */}
          <audio controls src={`/api/projects/${projectId}/assets/${selectedAudio.id}`} />
          {providerDisplayName(selectedAudio.provider) && <span className="provider-label">via {providerDisplayName(selectedAudio.provider)}</span>}
        </>
      )}
      {scene.audioStatus === "STALE" && audioTakes.length === 1 && (
        <button className="button button-secondary button-small" type="button" onClick={() => void handleAudioSelect(audioTakes[0]!.id)} disabled={audioSelecting !== null}>
          {audioSelecting ? "Selecting…" : "Reuse saved voiceover"}
        </button>
      )}

      {subtitleAsset && (
        <p className="subtitle-preview">
          <em>{subtitleText ?? "Loading captions…"}</em>
        </p>
      )}

      <div className="scene-action-row">
      <button className="button button-secondary button-small" type="button" onClick={handleAudioRetry} disabled={audioRetrying || scene.audioStatus === "QUEUED" || scene.audioStatus === "RUNNING"}>
        {audioRetrying ? "Retrying…" : "Retry audio"}
      </button>

      {audioTakes.length > 1 && (
        <ul className="scene-take-list">
          {audioTakes.map((take) => {
            const isSelected = scene.selectedAudioId === take.id;
            return (
              <li key={take.id}>
                <span>
                  v{take.version} ({take.source}){providerDisplayName(take.provider) ? ` via ${providerDisplayName(take.provider)}` : ""}
                </span>
                {isSelected ? (
                  <span>Selected</span>
                ) : (
                  <button className="button button-secondary button-small"
                    type="button"
                    onClick={() => handleAudioSelect(take.id)}
                    disabled={audioSelecting === take.id}
                  >
                    {audioSelecting === take.id ? "Selecting…" : "Select this take"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <label className="upload-label">
        Upload replacement audio
        <input
          ref={audioFileInputRef}
          type="file"
          accept="audio/*"
          disabled={audioUploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleAudioUpload(file);
          }}
        />
      </label>
      </div>
      </section>

      <section className="scene-stage-panel">
        <h3>Motion clips</h3>
        <p>{scene.subClips?.filter((subClip) => subClip.clipStatus === "SUCCEEDED").length ?? 0} of {scene.subClips?.length ?? 0} clips ready</p>
        <ol className="scene-list">
          {(scene.subClips ?? []).map((subClip) => (
            <SubClipPanel key={subClip.id} projectId={projectId} scene={scene} subClip={subClip} onError={onError} onRateLimitCountdown={onRateLimitCountdown} onImageGenerationStarted={onImageGenerationStarted} />
          ))}
        </ol>
      </section>
    </li>
  );
}

function SubClipPanel({ projectId, scene, subClip, onError, onRateLimitCountdown, onImageGenerationStarted }: {
  projectId: string;
  scene: SceneCard;
  subClip: NonNullable<SceneCard["subClips"]>[number];
  onError: (message: string | null) => void;
  onRateLimitCountdown: (seconds: number | null) => void;
  onImageGenerationStarted: (sceneId: string) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [motionPrompt, setMotionPrompt] = useState(subClip.motionPrompt);
  const [camera, setCamera] = useState(subClip.camera);
  const [imagePrompt, setImagePrompt] = useState(subClip.imagePrompt ?? "");
  useEffect(() => {
    setMotionPrompt(subClip.motionPrompt);
    setCamera(subClip.camera);
    setImagePrompt(subClip.imagePrompt ?? "");
  }, [subClip.motionPrompt, subClip.camera, subClip.imagePrompt]);

  const base = `/api/projects/${projectId}/scenes/${scene.id}/subclips/${subClip.id}`;
  const assets = scene.assets ?? [];
  const clipTakes = assets.filter((asset) => asset.kind === "CLIP" && asset.subClipId === subClip.id);
  const imageTakes = assets.filter((asset) => asset.kind === "SCENE_IMAGE" && asset.subClipId === subClip.id);
  const selectedClip = clipTakes.find((take) => take.id === subClip.selectedClipId);
  // A MUSE_DIRECT sub-clip never has a per-subclip image, and -- unlike a
  // SCENE_IMAGE sub-clip -- it also doesn't share the scene's own image:
  // there is no image step at all for it (spec Desired behavior §2), so
  // reading `scene.imageStatus`/`scene.selectedImageId` here as if it were
  // one would be misleading.
  const isMuseDirect = subClip.imageSource === "MUSE_DIRECT";
  const imageStatus = isMuseDirect ? null : subClip.imageSource === "FRESH" ? subClip.imageStatus : scene.imageStatus;
  const imageId = isMuseDirect ? null : subClip.imageSource === "FRESH" ? subClip.selectedImageId : scene.selectedImageId;

  async function submit(key: string, url: string, body?: unknown, method = "POST") {
    onError(null);
    setBusy(key);
    try {
      const res = await fetchWithConcurrencyRetry(url, {
        method,
        ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      }, onRateLimitCountdown);
      if (!res.ok) {
        onError(describeApiError(await res.json().catch(() => null), res.status));
        return;
      }
      router.refresh();
    } catch {
      onError("Network error — please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    const changes = {
      ...(motionPrompt !== subClip.motionPrompt ? { motionPrompt } : {}),
      ...(camera !== subClip.camera ? { camera } : {}),
      ...(subClip.imageSource === "FRESH" && imagePrompt !== subClip.imagePrompt ? { imagePrompt } : {}),
    };
    if (Object.keys(changes).length) await submit("save", base, changes, "PATCH");
  }

  async function upload(file: File, kind: "clip" | "image") {
    onError(null);
    setBusy(`upload-${kind}`);
    try {
      const body: { filename: string; mime: string; width?: number; height?: number } = { filename: file.name, mime: file.type || "application/octet-stream" };
      if (kind === "image") {
        const url = URL.createObjectURL(file);
        try {
          const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
            img.onerror = reject;
            img.src = url;
          });
          body.width = dimensions.width;
          body.height = dimensions.height;
        } finally { URL.revokeObjectURL(url); }
      }
      const presign = await fetch(`${base}/${kind}/upload`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!presign.ok) { onError(describeApiError(await presign.json().catch(() => null), presign.status)); return; }
      const { url } = await presign.json() as { url: string };
      const put = await fetch(url, { method: "PUT", headers: { "Content-Type": body.mime }, body: file });
      if (!put.ok) { onError(`Upload failed: ${put.status}`); return; }
      router.refresh();
    } catch { onError("Could not upload this file. Please try again."); }
    finally { setBusy(null); }
  }

  return (
    <li className="scene-card">
      <header className="scene-card-header">
        <div><p className="eyebrow">Clip {subClip.order}</p><h4>{subClip.durationSec} seconds · {subClip.camera.replaceAll("_", " ")}</h4></div>
        <span className="status-pill">{isMuseDirect ? "Direct to video (Muse)" : subClip.imageSource === "FRESH" ? "Fresh image" : "Scene image"}</span>
        {selectedClip?.source === "FALLBACK" && <span className="status-pill status-warning">Ken Burns fallback</span>}
      </header>
      <div className="scene-stage-grid">
        {/* MUSE_DIRECT never has an image step at all (no SCENE_IMAGE/FRESH
            asset is ever generated for it), so showing an "Image" status
            here would misleadingly read as permanently pending. */}
        {!isMuseDirect && <StageStatus label="Image" status={imageStatus ?? undefined} />}
        <StageStatus label="Motion clip" status={subClip.clipStatus} displayOverride={selectedClip?.source === "FALLBACK" ? "Fallback zoom" : undefined} />
      </div>
      <div className="scene-edit-fields">
        <label className="review-field">Motion prompt<textarea value={motionPrompt} onChange={(event) => setMotionPrompt(event.target.value)} onBlur={() => void save()} /></label>
        <label className="review-field">Camera<input value={camera} onChange={(event) => setCamera(event.target.value)} onBlur={() => void save()} /></label>
        {subClip.imageSource === "FRESH" && <label className="review-field">Fresh image prompt<textarea value={imagePrompt} onChange={(event) => setImagePrompt(event.target.value)} onBlur={() => void save()} /></label>}
      </div>
      {subClip.imageSource === "FRESH" && (
        <div className="scene-stage-panel">
          <h5>Fresh image takes</h5>
          {imageTakes.length === 0 && <p className="scene-empty-media">No fresh image yet.</p>}
          <ul className="scene-media">{imageTakes.map((take) => <li className="scene-take" key={take.id}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="scene-thumb" src={`/api/projects/${projectId}/assets/${take.id}`} alt={`Clip ${subClip.order} image take ${take.version}`} />
            {take.id === imageId ? <span>Selected</span> : <button className="button button-secondary button-small" type="button" disabled={busy !== null} onClick={() => void submit(`image-${take.id}`, `${base}/image/select`, { assetId: take.id })}>Use this image</button>}
          </li>)}</ul>
          <div className="scene-action-row">
            <button className="button button-secondary button-small" type="button" disabled={busy !== null || imageStatus === "QUEUED" || imageStatus === "RUNNING"} onClick={() => { onImageGenerationStarted(scene.id); void submit("image-retry", `${base}/image/retry`, {}); }}>{imageTakes.length ? "Regenerate image" : "Generate image"}</button>
            <label className="upload-label">Upload fresh image<input type="file" accept="image/*" disabled={busy !== null} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file, "image"); }} /></label>
          </div>
        </div>
      )}
      <div className="scene-stage-panel">
        {selectedClip && <>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video className="scene-video" controls src={`/api/projects/${projectId}/assets/${selectedClip.id}`} />
          <span className="provider-label">via {selectedClip.source === "FALLBACK" ? "Ken Burns" : providerDisplayName(selectedClip.provider) ?? "unknown"}</span>
        </>}
        <div className="scene-action-row">
          <button className="button button-secondary" type="button" disabled={busy !== null || (!isMuseDirect && imageStatus !== "SUCCEEDED") || subClip.clipStatus === "QUEUED" || subClip.clipStatus === "RUNNING"} onClick={() => void submit("clip-retry", `${base}/clip/retry`)}>{clipTakes.length ? "Regenerate clip" : "Generate clip"}</button>
          <label className="upload-label">Upload replacement clip<input type="file" accept="video/*" disabled={busy !== null} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file, "clip"); }} /></label>
        </div>
        {!isMuseDirect && imageStatus !== "SUCCEEDED" && <p className="field-hint">The clip starts after its image is ready.</p>}
        {clipTakes.length > 0 && <ul className="scene-take-list">{clipTakes.map((take) => <li key={take.id}>
          <span>v{take.version} ({take.source})</span>
          {take.id === subClip.selectedClipId ? <span>Selected</span> : <button className="button button-secondary button-small" type="button" disabled={busy !== null} onClick={() => void submit(`clip-${take.id}`, `${base}/clip/select`, { assetId: take.id })}>Select this take</button>}
        </li>)}</ul>}
      </div>
    </li>
  );
}

function StageStatus({
  label,
  status,
  waiting = false,
  pendingLabel,
  displayOverride,
}: {
  label: string;
  status?: string;
  waiting?: boolean;
  pendingLabel?: string;
  displayOverride?: string;
}) {
  const current = status ?? "NOT_STARTED";
  const isRunning = waiting || current === "QUEUED" || current === "RUNNING";
  const display = pendingLabel ?? (waiting ? "Starting" : displayOverride ?? (current === "NOT_STARTED" || current === "PENDING" ? "Not started" : current.toLowerCase()));
  const statusClass = isRunning ? "status-running" : displayOverride ? "status-quota_exhausted" : `status-${current.toLowerCase()}`;
  return (
    <div className="scene-stage-status">
      <span>{label}</span>
      <span className={`status-pill ${statusClass}`}>
        {isRunning && <span className="spinner" aria-hidden="true" />}
        {display}
      </span>
    </div>
  );
}

function StageError({
  stage,
  code,
  message,
  retryAfterSec,
}: {
  stage: "image" | "voiceover" | "motion clip";
  code: string | null | undefined;
  message: string;
  retryAfterSec?: number;
}) {
  return (
    <div className="scene-stage-error" role="alert">
      <strong>{code ?? "GENERATION_FAILED"}</strong>
      <p>{describeProviderFailure(stage, code ?? undefined, message, retryAfterSec)}</p>
    </div>
  );
}
