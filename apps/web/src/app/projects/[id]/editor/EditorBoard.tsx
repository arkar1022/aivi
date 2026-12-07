"use client";

import { useEffect, useRef, useState } from "react";
import type { Edl, EdlVideoClip } from "@storyreel/core";
import { createReorderScenesCommand, createTrimClipCommand, useEdlHistory } from "./useEdlHistory";
import type { EdlCommand } from "./useEdlHistory";
import { MediaLibraryPanel } from "./MediaLibraryPanel";
import type { ArmedReplaceTarget } from "./MediaLibraryPanel";
import { MusicPanel } from "./MusicPanel";
import { SubtitleStylePanel } from "./SubtitleStylePanel";
import { PreviewPlayer } from "./PreviewPlayer";
import { ExportPanel } from "./ExportPanel";
import type { ExportJobEvent, ExportLayout } from "./ExportPanel";
import type { EditorAssetSummary as AssetSummary } from "./types";

/**
 * `/projects/:id/editor` board (ARCHITECTURE.md §9 "Editor & EDL"). Plain
 * controlled UI, same convention as `scenes/SceneBoard.tsx` (no
 * form-library/CSS dependency, direct `fetch` calls to the existing REST
 * routes).
 *
 * - No EDL yet (`initialEdl === null`, Task 2's `project.edl` is `Json?`,
 *   absent until the first `POST .../edl/assemble`): a single "Assemble
 *   timeline" button.
 * - Once an EDL exists: `EditorWorkspace` below owns the actual
 *   reorder/trim/undo/redo/autosave loop. Split into its own component
 *   (not an `if` inside this one) so `useEdlHistory` -- which needs a
 *   non-null `Edl` to initialize its command stack -- is never called
 *   conditionally; it mounts fresh (remounting on each successful
 *   assemble via the `key`) once `edl` is set.
 */

interface SceneSummary {
  id: string;
  index: number;
  durationSec: number;
}

interface EditorBoardProps {
  projectId: string;
  initialEdl: Edl | null;
  initialVersion: number;
  layout: ExportLayout;
  scenes: SceneSummary[];
  assets: AssetSummary[];
}

export function EditorBoard({ projectId, initialEdl, initialVersion, layout, scenes, assets }: EditorBoardProps) {
  const [edl, setEdl] = useState<Edl | null>(initialEdl);
  const [version, setVersion] = useState(initialVersion);
  const [assembling, setAssembling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [assembleCount, setAssembleCount] = useState(0);
  const [exportEvent, setExportEvent] = useState<ExportJobEvent | null>(null);

  // Project-wide RENDER/ZIP progress (M7 Export Task 5), same "no per-job id
  // on the payload" SSE shape `scenes/SceneBoard.tsx`'s own
  // SCENE_IMAGE/TTS/VIDEO_CLIP filter uses -- widened here to the two export
  // job types instead, since this page has no use for the scene-generation
  // ones. `render.ts`/`zip.ts` publish `{ type, status, assetId? }`;
  // forwarded to `ExportPanel` as-is so it can clear its own pending state
  // and surface the download link or failure.
  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (event) => {
      let message: { type?: string; status?: string; assetId?: string };
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type !== "RENDER" && message.type !== "ZIP") return;
      if (message.status !== "SUCCEEDED" && message.status !== "FAILED") return;
      setExportEvent({
        type: message.type,
        status: message.status,
        assetId: message.assetId,
      });
    };

    return () => {
      source.close();
    };
  }, [projectId]);

  async function handleAssemble() {
    setError(null);
    setAssembling(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/edl/assemble`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      const data = (await res.json()) as { edl: Edl; version: number; warnings?: string[] };
      setEdl(data.edl);
      setVersion(data.version);
      setWarnings(data.warnings ?? []);
      setAssembleCount((count) => count + 1);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setAssembling(false);
    }
  }

  if (!edl) {
    return (
      <section>
        {error && <p role="alert">{error}</p>}
        <button type="button" onClick={handleAssemble} disabled={assembling}>
          {assembling ? "Assembling…" : "Assemble timeline"}
        </button>
        <ExportPanel
          projectId={projectId}
          layout={layout}
          existingAssets={assets}
          exportEvent={exportEvent}
        />
      </section>
    );
  }

  return (
    <section>
      {error && <p role="alert">{error}</p>}
      {warnings.length > 0 && (
        <ul>
          {warnings.map((warning, i) => (
            <li key={i}>{warning}</li>
          ))}
        </ul>
      )}
      <button type="button" onClick={handleAssemble} disabled={assembling}>
        {assembling ? "Re-assembling…" : "Re-assemble timeline"}
      </button>
      <EditorWorkspace
        key={assembleCount}
        projectId={projectId}
        initialEdl={edl}
        initialVersion={version}
        scenes={scenes}
        assets={assets}
      />
      <ExportPanel
        projectId={projectId}
        layout={layout}
        existingAssets={assets}
        exportEvent={exportEvent}
      />
    </section>
  );
}

const AUTOSAVE_DELAY_MS = 1500;

/**
 * §9's own documented `subtitleStyles.default` values (same literal values
 * `assembleEdl.ts` seeds a freshly-assembled EDL with) -- a fallback only
 * for the belt-and-suspenders case where `subtitleStyles.default` is
 * somehow absent from a stored EDL (every writer sets it).
 */
const DEFAULT_SUBTITLE_STYLE = {
  font: "Noto Sans Myanmar",
  size: 42,
  color: "#FFFFFF",
  outline: 3,
  position: "bottom",
};

/**
 * Swaps the `assetId` on one track entry (`trackKind`/`entryId`), by id --
 * the "replace media from asset library" editor feature (§9). Only the
 * four track kinds whose entries carry an `assetId` field are supported
 * (`subtitle` cues don't -- they reference `style`, not an asset). Defined
 * here rather than in `useEdlHistory.ts` (out of this task's Files
 * allowed) but follows that module's exact `{apply, invert}` pure-function
 * shape, same "caller supplies the prior value" convention as
 * `createTrimClipCommand`.
 */
function createSwapAssetCommand(
  trackKind: ArmedReplaceTarget["trackKind"],
  entryId: string,
  fromAssetId: string,
  toAssetId: string,
): EdlCommand {
  function setAssetId(edl: Edl, assetId: string): Edl {
    return {
      ...edl,
      tracks: {
        ...edl.tracks,
        [trackKind]: edl.tracks[trackKind].map((entry) =>
          entry.id === entryId ? { ...entry, assetId } : entry,
        ),
      },
    };
  }

  return {
    apply: (edl) => setAssetId(edl, toAssetId),
    invert: (edl) => setAssetId(edl, fromAssetId),
  };
}

function EditorWorkspace({
  projectId,
  initialEdl,
  initialVersion,
  scenes,
  assets,
}: {
  projectId: string;
  initialEdl: Edl;
  initialVersion: number;
  scenes: SceneSummary[];
  assets: AssetSummary[];
}) {
  const history = useEdlHistory(initialEdl);
  const versionRef = useRef(initialVersion);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [armed, setArmed] = useState<ArmedReplaceTarget | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef(history.state);
  stateRef.current = history.state;

  const assetById = new Map(assets.map((asset) => [asset.id, asset] as const));

  function handlePickFromLibrary(target: ArmedReplaceTarget, newAssetId: string) {
    const entry = history.state.tracks[target.trackKind].find((item) => item.id === target.entryId);
    if (!entry) return;
    history.dispatch(createSwapAssetCommand(target.trackKind, target.entryId, entry.assetId, newAssetId));
    setArmed(null);
  }

  useEffect(() => {
    if (conflict) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void (async () => {
        setSaving(true);
        try {
          const res = await fetch(`/api/projects/${projectId}/edl`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ edl: stateRef.current, version: versionRef.current }),
          });
          if (res.status === 409) {
            setConflict(true);
            return;
          }
          if (!res.ok) return;
          const data = (await res.json()) as { project: { version: number } };
          versionRef.current = data.project.version;
        } catch {
          // Autosave is best-effort; the next edit's debounce retries.
        } finally {
          setSaving(false);
        }
      })();
    }, AUTOSAVE_DELAY_MS);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
    // Re-run on every history change so the debounce timer restarts; `conflict`
    // also gated so no further autosave fires once a 409 has been seen.
  }, [history.state, conflict, projectId]);

  function handleMove(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= history.state.tracks.video.length) return;
    history.dispatch(createReorderScenesCommand(index, target));
  }

  function handleTrim(entry: EdlVideoClip, field: "in" | "out", rawValue: number) {
    if (Number.isNaN(rawValue)) return;
    const asset = assetById.get(entry.assetId);
    const maxOut = asset?.durationSec ?? Number.POSITIVE_INFINITY;
    let nextIn = entry.in;
    let nextOut = entry.out;
    if (field === "in") {
      nextIn = Math.max(0, Math.min(rawValue, entry.out - 0.01));
    } else {
      nextOut = Math.max(entry.in + 0.01, Math.min(rawValue, maxOut));
    }
    if (nextIn === entry.in && nextOut === entry.out) return;
    history.dispatch(
      createTrimClipCommand(entry.id, { in: entry.in, out: entry.out }, { in: nextIn, out: nextOut }),
    );
  }

  return (
    <div>
      {conflict && (
        <p role="alert">
          This project was edited elsewhere — reload to see the latest.{" "}
          <button type="button" onClick={() => setConflict(false)}>
            Dismiss
          </button>
        </p>
      )}

      <div>
        <button type="button" onClick={history.undo} disabled={!history.canUndo}>
          Undo
        </button>
        <button type="button" onClick={history.redo} disabled={!history.canRedo}>
          Redo
        </button>
        {saving && <span> Saving…</span>}
      </div>

      <ol>
        {history.state.tracks.video.map((entry, index) => {
          const asset = assetById.get(entry.assetId);
          const sceneIndex = scenes[index]?.index ?? index + 1;
          const effectiveDuration = (entry.out - entry.in) / entry.speed;
          return (
            <li key={entry.id} style={{ background: "#dbeafe", padding: 8, marginBottom: 4 }}>
              <strong>
                Scene {sceneIndex} · {effectiveDuration.toFixed(2)}s
              </strong>
              <div>
                <button type="button" onClick={() => handleMove(index, -1)} disabled={index === 0}>
                  Move up
                </button>
                <button
                  type="button"
                  onClick={() => handleMove(index, 1)}
                  disabled={index === history.state.tracks.video.length - 1}
                >
                  Move down
                </button>
                <button
                  type="button"
                  onClick={() => setArmed({ trackKind: "video", entryId: entry.id })}
                  disabled={armed?.entryId === entry.id}
                >
                  {armed?.entryId === entry.id ? "Armed — pick from library below" : "Replace"}
                </button>
              </div>
              <label>
                In
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  max={entry.out}
                  value={entry.in}
                  onChange={(e) => handleTrim(entry, "in", Number(e.target.value))}
                />
              </label>
              <label>
                Out
                <input
                  type="number"
                  step="0.01"
                  min={entry.in}
                  max={asset?.durationSec ?? undefined}
                  value={entry.out}
                  onChange={(e) => handleTrim(entry, "out", Number(e.target.value))}
                />
              </label>
            </li>
          );
        })}
      </ol>

      <PreviewPlayer projectId={projectId} edl={history.state} />

      <MediaLibraryPanel
        projectId={projectId}
        assets={assets}
        armed={armed}
        onPick={handlePickFromLibrary}
      />

      <MusicPanel
        projectId={projectId}
        assets={assets}
        music={history.state.tracks.music[0] ?? null}
        dispatch={history.dispatch}
      />

      <SubtitleStylePanel
        style={history.state.subtitleStyles.default ?? DEFAULT_SUBTITLE_STYLE}
        dispatch={history.dispatch}
      />
    </div>
  );
}
