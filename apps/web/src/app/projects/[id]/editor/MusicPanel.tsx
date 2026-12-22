"use client";

import { useEffect, useRef, useState } from "react";
import type { Edl, EdlMusicClip } from "@storyreel/core";
import type { EdlCommand } from "./useEdlHistory";
import type { EditorAssetSummary } from "./types";

/**
 * `/projects/:id/editor` music panel (M6 Editor Task 4's "background music
 * library + upload" -- §9's editor-features line, `tracks.music`).
 *
 * Lists the project's `MUSIC`-kind assets (same `assets` prop as
 * `MediaLibraryPanel`); the upload control reuses Task 2's existing `POST
 * /api/projects/:id/music/upload` route verbatim (presign -> direct `PUT`,
 * same two-step pattern `SceneBoard.tsx`'s own upload handlers use) rather
 * than duplicating its presign/Asset-create logic.
 *
 * Selecting a music asset, or editing `gainDb`/`duckUnderVoice`, dispatches
 * a `createSetMusicCommand` through the shared `useEdlHistory` instance
 * (passed in as `dispatch`) -- defined in this file per the brief (new EDL
 * command constructors for this task's panels live in the panel files,
 * not in `useEdlHistory.ts`, which is out of this task's Files allowed).
 */

export type MusicLibraryAsset = EditorAssetSummary;

interface MusicPanelProps {
  projectId: string;
  assets: MusicLibraryAsset[];
  music: EdlMusicClip | null;
  dispatch: (command: EdlCommand) => void;
}

const MUSIC_ENTRY_ID = "m1";

/**
 * Sets (or creates) the EDL's single music-track entry. `from` is the
 * prior entry (or `null` if there wasn't one yet) so `invert` can restore
 * it exactly -- same "caller supplies the prior value" shape as
 * `createTrimClipCommand`.
 */
export function createSetMusicCommand(
  from: EdlMusicClip | null,
  to: EdlMusicClip,
): EdlCommand {
  function setMusic(edl: Edl, entry: EdlMusicClip | null): Edl {
    return {
      ...edl,
      tracks: {
        ...edl.tracks,
        music: entry ? [entry] : [],
      },
    };
  }

  return {
    apply: (edl) => setMusic(edl, to),
    invert: (edl) => setMusic(edl, from),
  };
}

export function MusicPanel({ projectId, assets, music, dispatch }: MusicPanelProps) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatingJobId, setGeneratingJobId] = useState<string | null>(null);
  const musicRef = useRef(music);
  musicRef.current = music;

  const musicAssets = assets.filter((asset) => asset.kind === "MUSIC");

  useEffect(() => {
    if (!generatingJobId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function checkStatus() {
      try {
        const res = await fetch(`/api/projects/${projectId}/music/jobs/${generatingJobId}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`Status request failed: ${res.status}`);
        const latest = (await res.json()) as { status: string; music: EdlMusicClip | null };
        if (stopped) return;
        if (latest.status === "SUCCEEDED") {
          if (latest.music) dispatch(createSetMusicCommand(musicRef.current, latest.music));
          setGeneratingJobId(null);
          return;
        }
        if (latest.status === "FAILED" || latest.status === "CANCELLED") {
          setError("Music suggestion failed — please try again.");
          setGeneratingJobId(null);
          return;
        }
      } catch {
        // A transient network error does not mean the job stopped.
      }
      if (!stopped) timer = setTimeout(checkStatus, 2500);
    }

    void checkStatus();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [generatingJobId, projectId, dispatch]);

  async function handleGenerate() {
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/music/generate`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      const { job } = (await res.json()) as { job: { id: string } };
      setGeneratingJobId(job.id);
    } catch {
      setError("Network error — please try again.");
    }
  }

  function pickMusic(assetId: string) {
    const next: EdlMusicClip = {
      id: music?.id ?? MUSIC_ENTRY_ID,
      assetId,
      start: music?.start ?? 0,
      end: music?.end ?? 60,
      gainDb: music?.gainDb ?? -18,
      duckUnderVoice: music?.duckUnderVoice ?? true,
    };
    dispatch(createSetMusicCommand(music, next));
  }

  function updateGainDb(rawValue: number) {
    if (!music || Number.isNaN(rawValue)) return;
    dispatch(createSetMusicCommand(music, { ...music, gainDb: rawValue }));
  }

  function updateDuckUnderVoice(duckUnderVoice: boolean) {
    if (!music) return;
    dispatch(createSetMusicCommand(music, { ...music, duckUnderVoice }));
  }

  async function handleUpload(file: File) {
    setError(null);
    setUploading(true);
    try {
      const presignRes = await fetch(`/api/projects/${projectId}/music/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, mime: file.type || "application/octet-stream" }),
      });
      if (!presignRes.ok) {
        const data = await presignRes.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${presignRes.status}`);
        return;
      }
      const { url, assetId } = (await presignRes.json()) as { url: string; assetId: string };

      const putRes = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!putRes.ok) {
        setError(`Upload failed: ${putRes.status}`);
        return;
      }
      pickMusic(assetId);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className="editor-inspector-card">
      <div className="editor-section-heading"><div><span className="editor-section-kicker">SOUNDTRACK</span><h2>Background music</h2></div></div>
      <button className="button button-secondary" type="button" onClick={handleGenerate} disabled={generatingJobId !== null}>
        {generatingJobId !== null ? "Finding a track…" : "Generate suggested music"}
      </button>
      <label className="editor-upload-control">Upload music
      <input
        type="file"
        accept="audio/*"
        disabled={uploading}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleUpload(file);
        }}
      />
      </label>
      {error && <p className="editor-alert" role="alert">{error}</p>}

      <div className="editor-music-assets">
        {musicAssets.map((asset) => (
          <div key={asset.id}>
            <button className={music?.assetId === asset.id ? "is-selected" : ""} type="button" onClick={() => pickMusic(asset.id)}>
              <span>♫</span><span>Audio file <small>{asset.durationSec != null ? `${asset.durationSec.toFixed(1)} sec` : asset.id.slice(0, 10)}</small></span><b>{music?.assetId === asset.id ? "Added" : "Add"}</b>
            </button>
          </div>
        ))}
      </div>

      {music && (
        <div className="editor-music-settings">
          <label>
            Music level <span>{music.gainDb} dB</span>
            <input
              type="range"
              min="-36"
              max="0"
              step="1"
              value={music.gainDb}
              onChange={(e) => updateGainDb(Number(e.target.value))}
            />
          </label>
          <label className="editor-toggle-row">
            Lower music under narration
            <input
              type="checkbox"
              checked={music.duckUnderVoice}
              onChange={(e) => updateDuckUnderVoice(e.target.checked)}
            />
          </label>
        </div>
      )}
    </section>
  );
}
