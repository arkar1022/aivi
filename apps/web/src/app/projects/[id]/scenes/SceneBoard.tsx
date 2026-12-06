"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * `/projects/:id/scenes` review/edit screen (ARCHITECTURE.md §4.1, §4.3,
 * §5, §6.1). Plain controlled UI, same convention as
 * `story/StoryReview.tsx` (no form-library/CSS dependency, direct `fetch`
 * calls to the existing REST routes).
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
 */

interface SceneCard {
  id: string;
  index: number;
  voiceover: string;
  imagePrompt: string;
  motionPrompt: string;
  durationSec: number;
  camera: string | null;
  onScreenText: string | null;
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
  const [status, setStatus] = useState(initialStatus);
  const [scenes, setScenes] = useState<SceneCard[]>(initialScenes);
  const [estimate, setEstimate] = useState<EstimateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);

  const fetchEstimate = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/estimate`);
    if (!res.ok) return;
    const data = (await res.json()) as EstimateResponse;
    setEstimate(data);
  }, [projectId]);

  useEffect(() => {
    void fetchEstimate();
  }, [fetchEstimate, status]);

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

  return (
    <section>
      {error && <p role="alert">{error}</p>}

      {estimate && (
        <p>
          Estimated cost: ${estimate.costUsd.toFixed(2)} · Estimated time: {estimate.timeSeconds}s
        </p>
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
}: {
  projectId: string;
  scene: SceneCard;
  onSaved: (updated: Pick<SceneCard, "id" | "voiceover" | "imagePrompt" | "motionPrompt">) => void;
}) {
  const [voiceover, setVoiceover] = useState(scene.voiceover);
  const [imagePrompt, setImagePrompt] = useState(scene.imagePrompt);
  const [motionPrompt, setMotionPrompt] = useState(scene.motionPrompt);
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
    </li>
  );
}
