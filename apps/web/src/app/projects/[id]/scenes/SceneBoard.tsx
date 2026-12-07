"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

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
  id: string;
  kind: string;
  version: number;
  source: string;
  storageKey: string;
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
  imageStatus?: string;
  selectedImageId?: string | null;
  audioStatus?: string;
  selectedAudioId?: string | null;
  clipStatus?: string;
  selectedClipId?: string | null;
  assets?: SceneTake[];
}

interface EstimateResponse {
  costUsd: number;
  timeSeconds: number;
}

interface SceneBoardProps {
  projectId: string;
  initialStatus: string;
  initialScenes: SceneCard[];
}

export function SceneBoard({ projectId, initialStatus, initialScenes }: SceneBoardProps) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [scenes, setScenes] = useState<SceneCard[]>(initialScenes);
  const [estimate, setEstimate] = useState<EstimateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [generating, setGenerating] = useState(false);

  const fetchEstimate = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/estimate`);
    if (!res.ok) return;
    const data = (await res.json()) as EstimateResponse;
    setEstimate(data);
  }, [projectId]);

  useEffect(() => {
    void fetchEstimate();
  }, [fetchEstimate, status]);

  // Same "project-wide, not per-scene" SSE refresh as `CharacterBoard.tsx`:
  // the payload carries no per-scene id, only `type: "SCENE_IMAGE"` /
  // `type: "TTS"` / `type: "VIDEO_CLIP"` (apps/worker/src/processors/
  // videoClip.ts / ttsFitCheck.ts), so any finished SCENE_IMAGE, TTS or
  // VIDEO_CLIP job refreshes the whole board.
  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (event) => {
      let message: { type?: string; status?: string };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type !== "SCENE_IMAGE" && message.type !== "TTS" && message.type !== "VIDEO_CLIP") return;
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
        setError(data?.error ?? `Request failed: ${res.status}`);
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
    setGenerating(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stages: ["image"] }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <section>
      {error && <p role="alert">{error}</p>}

      {estimate && (
        <p>
          Estimated cost: ${estimate.costUsd.toFixed(2)} · Estimated time: {estimate.timeSeconds}s
        </p>
      )}

      {scenes.length > 0 && (
        <button type="button" onClick={handleGenerateImages} disabled={generating}>
          {generating ? "Generating…" : "Generate images"}
        </button>
      )}

      {scenes.length > 0 && (
        <ol>
          {scenes.map((scene) => (
            <SceneCardItem
              key={scene.id}
              projectId={projectId}
              scene={scene}
              onSaved={(updated) =>
                setScenes((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)))
              }
              onError={setError}
            />
          ))}
        </ol>
      )}

      {status === "CHARACTERS_READY" && scenes.length > 0 && (
        <button type="button" onClick={handleApproveScenes} disabled={approving}>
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
}: {
  projectId: string;
  scene: SceneCard;
  onSaved: (updated: Pick<SceneCard, "id" | "voiceover" | "imagePrompt" | "motionPrompt">) => void;
  onError: (message: string | null) => void;
}) {
  const router = useRouter();
  const [voiceover, setVoiceover] = useState(scene.voiceover);
  const [imagePrompt, setImagePrompt] = useState(scene.imagePrompt);
  const [motionPrompt, setMotionPrompt] = useState(scene.motionPrompt);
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
  const [clipGenerating, setClipGenerating] = useState(false);
  const [clipRetrying, setClipRetrying] = useState(false);
  const [clipSelecting, setClipSelecting] = useState<string | null>(null);
  const [clipUploading, setClipUploading] = useState(false);
  const clipFileInputRef = useRef<HTMLInputElement | null>(null);
  // Avoids re-saving on every blur when the field didn't actually change.
  const saved = useRef({
    voiceover: scene.voiceover,
    imagePrompt: scene.imagePrompt,
    motionPrompt: scene.motionPrompt,
  });

  async function save() {
    const current = { voiceover, imagePrompt, motionPrompt };
    if (
      current.voiceover === saved.current.voiceover &&
      current.imagePrompt === saved.current.imagePrompt &&
      current.motionPrompt === saved.current.motionPrompt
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
      scene: { id: string; voiceover: string; imagePrompt: string; motionPrompt: string };
    };
    saved.current = current;
    onSaved(data.scene);
  }

  async function handleRetry() {
    onError(null);
    setRetrying(true);
    try {
      // `imagePrompt` may already carry an unsaved edit the field holds;
      // this doubles as the "optionally edited prompt" the brief's Change
      // line describes for `retry`.
      const body =
        imagePrompt !== saved.current.imagePrompt ? { editPrompt: imagePrompt } : {};
      const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/image/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${res.status}`);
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
      const res = await fetch(`/api/projects/${projectId}/scenes/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stages: ["audio"], ids: [scene.id], force: audioTakes.length > 0 }),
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
      const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/audio/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        onError(data?.error ?? `Request failed: ${res.status}`);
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

  async function handleGenerateClip() {
    onError(null);
    setClipGenerating(true);
    try {
      // `force: clipTakes.length > 0` from the start -- `handleGenerateAudio`
      // above only grew this after the M4 track-end review caught
      // "Regenerate audio" silently no-op'ing against `scenes/run`'s own
      // idempotency key without it; same reasoning applies to clips.
      const res = await fetch(`/api/projects/${projectId}/scenes/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stages: ["clip"], ids: [scene.id], force: clipTakes.length > 0 }),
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
      setClipGenerating(false);
    }
  }

  async function handleClipRetry() {
    onError(null);
    setClipRetrying(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/clip/retry`, {
        method: "POST",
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
      setClipRetrying(false);
    }
  }

  async function handleClipSelect(assetId: string) {
    onError(null);
    setClipSelecting(assetId);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/clip/select`, {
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
      setClipSelecting(null);
    }
  }

  async function handleClipUpload(file: File) {
    onError(null);
    setClipUploading(true);
    try {
      const presignRes = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/clip/upload`, {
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
      setClipUploading(false);
      if (clipFileInputRef.current) clipFileInputRef.current.value = "";
    }
  }

  const assets = scene.assets ?? [];
  // Per §4.4 "keep the original": the processed take is the "real" preview
  // for a given version, the raw SCENE_IMAGE is only its fallback when no
  // processed variant exists yet for that version.
  const rawTakes = assets.filter((a) => a.kind === "SCENE_IMAGE");
  const processedByVersion = new Map(
    assets.filter((a) => a.kind === "SCENE_IMAGE_PROCESSED").map((a) => [a.version, a] as const),
  );
  const takes = rawTakes.map((raw) => ({ raw, preview: processedByVersion.get(raw.version) ?? raw }));

  const audioTakes = assets.filter((a) => a.kind === "AUDIO");
  const selectedAudio =
    audioTakes.find((a) => a.id === scene.selectedAudioId) ?? audioTakes[audioTakes.length - 1] ?? null;
  const subtitleAsset = assets.find((a) => a.kind === "SUBTITLE") ?? null;

  const clipTakes = assets.filter((a) => a.kind === "CLIP");
  const selectedClip =
    clipTakes.find((a) => a.id === scene.selectedClipId) ?? clipTakes[clipTakes.length - 1] ?? null;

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
    <li>
      <h2>Scene {scene.index}</h2>
      <label>
        Voiceover
        <textarea value={voiceover} onChange={(e) => setVoiceover(e.target.value)} onBlur={save} />
      </label>
      <label>
        Image prompt
        <textarea value={imagePrompt} onChange={(e) => setImagePrompt(e.target.value)} onBlur={save} />
      </label>
      <label>
        Motion prompt
        <textarea value={motionPrompt} onChange={(e) => setMotionPrompt(e.target.value)} onBlur={save} />
      </label>
      <p>Duration: {scene.durationSec}s</p>

      {scene.imageStatus && <p>Image status: {scene.imageStatus}</p>}

      <button type="button" onClick={handleRetry} disabled={retrying}>
        {retrying ? "Retrying…" : rawTakes.length > 0 ? "Retry" : "Generate this scene"}
      </button>

      <ul>
        {takes.map(({ raw, preview }) => {
          const isSelected = scene.selectedImageId === raw.id;
          return (
            <li key={raw.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a plain <img> is fine for a presigned-redirect URL that changes per request */}
              <img
                src={`/api/projects/${projectId}/assets/${preview.id}`}
                alt={`take v${raw.version} (${raw.source})`}
                title={preview.storageKey}
                width={160}
                height={160}
              />
              {isSelected ? (
                <span>Selected</span>
              ) : (
                <button type="button" onClick={() => handleSelect(raw.id)} disabled={selecting === raw.id}>
                  {selecting === raw.id ? "Selecting…" : "Select this take"}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <label>
        Upload a replacement take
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

      {scene.audioStatus && <p>Audio status: {scene.audioStatus}</p>}

      <button type="button" onClick={handleGenerateAudio} disabled={audioGenerating}>
        {audioGenerating ? "Generating…" : audioTakes.length > 0 ? "Regenerate audio" : "Generate audio"}
      </button>

      {selectedAudio && (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- the SRT text is rendered alongside as plain text below, not as a <track>
        <audio controls src={`/api/projects/${projectId}/assets/${selectedAudio.id}`} />
      )}

      {subtitleAsset && (
        <p>
          <em>{subtitleText ?? "Loading captions…"}</em>
        </p>
      )}

      <button type="button" onClick={handleAudioRetry} disabled={audioRetrying}>
        {audioRetrying ? "Retrying…" : "Retry audio"}
      </button>

      {audioTakes.length > 1 && (
        <ul>
          {audioTakes.map((take) => {
            const isSelected = scene.selectedAudioId === take.id;
            return (
              <li key={take.id}>
                <span>
                  v{take.version} ({take.source})
                </span>
                {isSelected ? (
                  <span>Selected</span>
                ) : (
                  <button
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

      <label>
        Upload a replacement audio take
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

      {scene.clipStatus && <p>Clip status: {scene.clipStatus}</p>}

      <button type="button" onClick={handleGenerateClip} disabled={clipGenerating}>
        {clipGenerating ? "Generating…" : clipTakes.length > 0 ? "Regenerate" : "Generate clip"}
      </button>

      {selectedClip && (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- the SRT text is rendered alongside separately, not as a <track>
        <video controls src={`/api/projects/${projectId}/assets/${selectedClip.id}`} width={320} />
      )}

      <button type="button" onClick={handleClipRetry} disabled={clipRetrying}>
        {clipRetrying ? "Retrying…" : "Retry clip"}
      </button>

      {clipTakes.length > 1 && (
        <ul>
          {clipTakes.map((take) => {
            const isSelected = scene.selectedClipId === take.id;
            return (
              <li key={take.id}>
                <span>
                  v{take.version} ({take.source})
                </span>
                {isSelected ? (
                  <span>Selected</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleClipSelect(take.id)}
                    disabled={clipSelecting === take.id}
                  >
                    {clipSelecting === take.id ? "Selecting…" : "Select this take"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <label>
        Upload a replacement clip
        <input
          ref={clipFileInputRef}
          type="file"
          accept="video/*"
          disabled={clipUploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleClipUpload(file);
          }}
        />
      </label>
    </li>
  );
}
