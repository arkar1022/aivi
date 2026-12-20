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
      <section className="editor-empty-state">
        <div className="editor-empty-icon">▶</div>
        <h2>Your timeline is ready to assemble</h2>
        <p>Bring your scene clips, Burmese narration and subtitles into the editor.</p>
        {error && <p role="alert">{error}</p>}
        <button className="button button-primary" type="button" onClick={handleAssemble} disabled={assembling}>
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
    <section className="editor-shell">
      {error && <p role="alert">{error}</p>}
      {warnings.length > 0 && (
        <ul>
          {warnings.map((warning, i) => (
            <li key={i}>{warning}</li>
          ))}
        </ul>
      )}
      <button className="button button-secondary editor-reassemble" type="button" onClick={handleAssemble} disabled={assembling}>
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
  outlineColor: "#000000",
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
    if (target < 0 || target >= videoGroupKeys.length) return;
    history.dispatch(createReorderScenesCommand(index, target));
  }

  const videoGroupKeys = [...new Set(history.state.tracks.video.map((entry) => entry.group ?? entry.id))];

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
    <div className="editor-workspace">
      {conflict && (
        <p className="editor-alert" role="alert">
          This project was edited elsewhere. Reload to see the latest.
          <button className="button button-secondary button-small" type="button" onClick={() => setConflict(false)}>Dismiss</button>
        </p>
      )}

      <div className="editor-workspace-toolbar">
        <div className="editor-history-tools">
          <button className="editor-tool-button" type="button" onClick={history.undo} disabled={!history.canUndo} aria-label="Undo" title="Undo">↶</button>
          <button className="editor-tool-button" type="button" onClick={history.redo} disabled={!history.canRedo} aria-label="Redo" title="Redo">↷</button>
        </div>
        <span className="editor-toolbar-divider" />
        <span className="editor-toolbar-label">{videoGroupKeys.length} scenes · {history.state.tracks.voice.length} voiceovers</span>
        <span className="editor-save-state">{saving ? <><i className="editor-save-dot is-saving" /> Saving changes…</> : <><i className="editor-save-dot" /> All changes saved</>}</span>
      </div>

      <section className="editor-monitor-panel">
        <div className="editor-section-heading">
          <div><span className="editor-section-kicker">PREVIEW</span><h2>Program monitor</h2></div>
          <span className="editor-format-badge">{history.state.width} × {history.state.height}</span>
        </div>
        <PreviewPlayer projectId={projectId} edl={history.state} />
      </section>

      <section className="editor-timeline-panel">
        <div className="editor-section-heading editor-timeline-heading">
          <div><span className="editor-section-kicker">SEQUENCE</span><h2>Timeline</h2></div>
          <span className="editor-timeline-hint">Drag ordering with the scene controls · trim clips below</span>
        </div>
        <div className="editor-timeline-scroll">
          <div className="editor-time-ruler"><span>00:00</span><span>00:05</span><span>00:10</span><span>00:15</span><span>00:20</span><span>00:25</span><span>00:30</span></div>
          <div className="editor-track-row">
            <div className="editor-track-label"><b>▰</b><span>Video</span></div>
            <div className="editor-track-content">
              {history.state.tracks.video.map((entry, index) => {
                const asset = assetById.get(entry.assetId);
                const groupKey = entry.group ?? entry.id;
                const groupIndex = videoGroupKeys.indexOf(groupKey);
                const firstInGroup = history.state.tracks.video.findIndex((clip) => (clip.group ?? clip.id) === groupKey) === index;
                const sceneIndex = entry.group?.match(/^scene-(\d+)$/)?.[1] ?? scenes[groupIndex]?.index ?? groupIndex + 1;
                const effectiveDuration = (entry.out - entry.in) / entry.speed;
                return (
                  <article className="editor-timeline-clip editor-video-clip" key={entry.id}>
                    <div className="editor-clip-title"><span>{String(sceneIndex).padStart(2, "0")}</span><strong>Scene {sceneIndex}</strong><small>{effectiveDuration.toFixed(1)}s</small></div>
                    <div className="editor-clip-actions">
                      {firstInGroup && <button type="button" onClick={() => handleMove(groupIndex, -1)} disabled={groupIndex === 0} aria-label="Move scene left" title="Move earlier">←</button>}
                      {firstInGroup && <button type="button" onClick={() => handleMove(groupIndex, 1)} disabled={groupIndex === videoGroupKeys.length - 1} aria-label="Move scene right" title="Move later">→</button>}
                      <button type="button" onClick={() => setArmed({ trackKind: "video", entryId: entry.id })} aria-label="Replace video" title={armed?.entryId === entry.id ? "Choose media below" : "Replace media"}>＋</button>
                    </div>
                    <details className="editor-trim-details">
                      <summary>Trim</summary>
                      <label>In <input type="number" step="0.1" min={0} max={entry.out} value={entry.in} onChange={(e) => handleTrim(entry, "in", Number(e.target.value))} /></label>
                      <label>Out <input type="number" step="0.1" min={entry.in} max={asset?.durationSec ?? undefined} value={entry.out} onChange={(e) => handleTrim(entry, "out", Number(e.target.value))} /></label>
                    </details>
                  </article>
                );
              })}
            </div>
          </div>
          <div className="editor-track-row">
            <div className="editor-track-label"><b>♫</b><span>Voice</span></div>
            <div className="editor-track-content editor-audio-track">
              {history.state.tracks.voice.map((entry, index) => (
                <div className="editor-timeline-clip editor-voice-clip" key={entry.id}>
                  <span>♫</span><strong>Voice {String(index + 1).padStart(2, "0")}</strong><small>{entry.start.toFixed(1)}s</small>
                  <div className="editor-waveform" aria-hidden="true">{Array.from({ length: 24 }, (_, bar) => <i key={bar} style={{ height: `${20 + ((bar * 19 + index * 13) % 60)}%` }} />)}</div>
                  <button type="button" onClick={() => setArmed({ trackKind: "voice", entryId: entry.id })} title="Replace voiceover" aria-label="Replace voiceover">＋</button>
                </div>
              ))}
            </div>
          </div>
          {history.state.tracks.music.length > 0 && (
            <div className="editor-track-row">
              <div className="editor-track-label"><b>♫</b><span>Music</span></div>
              <div className="editor-track-content editor-audio-track">
                {history.state.tracks.music.map((entry) => <div className="editor-timeline-clip editor-music-clip" key={entry.id}><span>♫</span><strong>Background music</strong></div>)}
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="editor-bottom-grid">
        <MediaLibraryPanel projectId={projectId} assets={assets} armed={armed} onPick={handlePickFromLibrary} />
        <aside className="editor-inspector">
          <MusicPanel projectId={projectId} assets={assets} music={history.state.tracks.music[0] ?? null} dispatch={history.dispatch} />
          <SubtitleStylePanel style={history.state.subtitleStyles.default ?? DEFAULT_SUBTITLE_STYLE} dispatch={history.dispatch} />
        </aside>
      </div>
    </div>
  );
}
