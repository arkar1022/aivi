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
  // the payload carries no per-scene id, only `type: "SCENE_IMAGE"`, so any
  // finished SCENE_IMAGE job refreshes the whole board.
  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (event) => {
      let message: { type?: string; status?: string };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type !== "SCENE_IMAGE") return;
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

  const assets = scene.assets ?? [];
  // Per §4.4 "keep the original": the processed take is the "real" preview
  // for a given version, the raw SCENE_IMAGE is only its fallback when no
  // processed variant exists yet for that version.
  const rawTakes = assets.filter((a) => a.kind === "SCENE_IMAGE");
  const processedByVersion = new Map(
    assets.filter((a) => a.kind === "SCENE_IMAGE_PROCESSED").map((a) => [a.version, a] as const),
  );
  const takes = rawTakes.map((raw) => ({ raw, preview: processedByVersion.get(raw.version) ?? raw }));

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
    </li>
  );
}
