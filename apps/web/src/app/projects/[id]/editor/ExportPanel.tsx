"use client";

import { useEffect, useState } from "react";
import type { EditorAssetSummary } from "./types";

/**
 * `/projects/:id/editor` export panel (M7 Export Task 5 -- ARCHITECTURE.md
 * §7's export resolutions per layout, wired to the existing
 * `POST /api/projects/:id/export` route (Tasks 3+4)). Plain controlled UI,
 * direct `fetch` calls, same convention as `MusicPanel.tsx`/
 * `MediaLibraryPanel.tsx` -- export itself is a single POST with no
 * presign/upload step.
 *
 * Resolution options come from the project's `layout` (§7's table):
 * landscape -> 1920x1080 / 1280x720, portrait -> 1080x1920 / 720x1280,
 * square -> 1080x1080 only.
 *
 * Pending state: after a successful POST, this panel holds the returned
 * `jobId` for that export `type` ("mp4"|"zip") and shows a
 * "Rendering…"/"Zipping…" label until a matching SSE event arrives via the
 * `exportEvent` prop (owned by `EditorBoard`'s `EventSource`, same
 * project-wide "any job of this type" shape `SceneBoard.tsx`'s own
 * `type`/`status` filter uses -- there is no per-job id on the SSE payload,
 * so this panel reacts to "a RENDER/ZIP event arrived" rather than "the
 * exact job we started," same assumption `SceneBoard.tsx` makes for its own
 * SCENE_IMAGE/TTS/VIDEO_CLIP events). `render.ts`/`zip.ts` publish
 * `{ type: "RENDER"|"ZIP", status: "SUCCEEDED"|"FAILED", assetId? }` --
 * `assetId` is present on `SUCCEEDED` only, so a download link can be
 * built directly from the SSE payload with no extra `GET /api/projects/:id`
 * refetch.
 *
 * `existingAssets` includes creation timestamps, so after a refresh the
 * newest RENDER/ZIP asset is selected explicitly rather than relying on
 * database result order.
 */

export type ExportLayout = "LANDSCAPE" | "PORTRAIT" | "SQUARE";

export interface ExportJobEvent {
  type: "RENDER" | "ZIP";
  status: "SUCCEEDED" | "FAILED";
  assetId?: string;
}

interface Resolution {
  width: number;
  height: number;
}

const RESOLUTIONS_BY_LAYOUT: Record<ExportLayout, Resolution[]> = {
  LANDSCAPE: [
    { width: 1920, height: 1080 },
    { width: 1280, height: 720 },
  ],
  PORTRAIT: [
    { width: 1080, height: 1920 },
    { width: 720, height: 1280 },
  ],
  SQUARE: [{ width: 1080, height: 1080 }],
};

interface ExportPanelProps {
  projectId: string;
  layout: ExportLayout;
  existingAssets: EditorAssetSummary[];
  exportEvent: ExportJobEvent | null;
}

type ExportKind = "mp4" | "zip";

function resolutionKey(r: Resolution): string {
  return `${r.width}x${r.height}`;
}

function newestAssetId(assets: EditorAssetSummary[], kind: "RENDER" | "ZIP"): string | null {
  return assets
    .filter((asset) => asset.kind === kind)
    .reduce<EditorAssetSummary | null>((latest, asset) => {
      if (!latest) return asset;
      const timeDelta = (Date.parse(asset.createdAt ?? "") || 0) - (Date.parse(latest.createdAt ?? "") || 0);
      return timeDelta > 0 || (timeDelta === 0 && asset.id.localeCompare(latest.id) > 0) ? asset : latest;
    }, null)?.id ?? null;
}

export function ExportPanel({ projectId, layout, existingAssets, exportEvent }: ExportPanelProps) {
  const resolutions = RESOLUTIONS_BY_LAYOUT[layout] ?? RESOLUTIONS_BY_LAYOUT.LANDSCAPE;
  const [resolution, setResolution] = useState<Resolution>(resolutions[0] ?? { width: 1920, height: 1080 });
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [includeMusic, setIncludeMusic] = useState(true);
  const [pending, setPending] = useState<Record<ExportKind, string | null>>({ mp4: null, zip: null });
  const [error, setError] = useState<string | null>(null);
  const [downloadAssetId, setDownloadAssetId] = useState<Record<ExportKind, string | null>>({
    mp4: newestAssetId(existingAssets, "RENDER"),
    zip: newestAssetId(existingAssets, "ZIP"),
  });

  // Refresh selections when the server sends an updated asset list. Keep the
  // current link if no matching asset exists in the refreshed props yet.
  useEffect(() => {
    const latestMp4 = newestAssetId(existingAssets, "RENDER");
    const latestZip = newestAssetId(existingAssets, "ZIP");
    setDownloadAssetId((current) => ({
      mp4: latestMp4 ?? current.mp4,
      zip: latestZip ?? current.zip,
    }));
  }, [existingAssets]);

  // A RENDER/ZIP SSE event arrived: clear this export's pending state and
  // either record the new download or surface the failure.
  useEffect(() => {
    if (!exportEvent) return;
    const kind: ExportKind = exportEvent.type === "RENDER" ? "mp4" : "zip";
    setPending((prev) => ({ ...prev, [kind]: null }));
    if (exportEvent.status === "SUCCEEDED" && exportEvent.assetId) {
      const assetId = exportEvent.assetId;
      setDownloadAssetId((prev) => ({ ...prev, [kind]: assetId }));
      setError(null);
    } else if (exportEvent.status === "FAILED") {
      setError(kind === "mp4" ? "MP4 export failed." : "ZIP export failed.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportEvent]);

  async function startExport(kind: ExportKind) {
    setError(null);
    setPending((prev) => ({ ...prev, [kind]: "pending" }));
    // Do not leave a previous MP4 link available while the user waits for a
    // fresh render; that file may have been exported with different options.
    setDownloadAssetId((prev) => ({ ...prev, [kind]: null }));
    try {
      const res = await fetch(`/api/projects/${projectId}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: kind,
          options: { resolution, burnSubtitles, includeMusic },
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.error === "NO_EDL") {
          setError("Assemble a timeline first.");
        } else {
          setError(data?.error ?? `Request failed: ${res.status}`);
        }
        setPending((prev) => ({ ...prev, [kind]: null }));
        return;
      }
      const data = (await res.json()) as { jobId: string; status?: string; assetId?: string };
      if (data.status === "SUCCEEDED" && data.assetId) {
        setDownloadAssetId((prev) => ({ ...prev, [kind]: data.assetId! }));
        setPending((prev) => ({ ...prev, [kind]: null }));
      } else {
        setPending((prev) => ({ ...prev, [kind]: data.jobId }));
      }
    } catch {
      setError("Network error — please try again.");
      setPending((prev) => ({ ...prev, [kind]: null }));
    }
  }

  return (
    <section className="editor-export-panel">
      <header className="editor-export-heading">
        <div><span className="editor-section-kicker">FINISH</span><h2>Export your video</h2></div>
        <p>Choose the final format and save your finished video or source files.</p>
      </header>
      {error && <p className="editor-export-error" role="alert">{error}</p>}

      <div className="editor-export-settings">
        <label className="editor-export-resolution">
          <span>Video resolution</span>
          <select
            value={resolutionKey(resolution)}
            onChange={(e) => {
              const next = resolutions.find((r) => resolutionKey(r) === e.target.value);
              if (next) setResolution(next);
            }}
          >
            {resolutions.map((r) => (
              <option key={resolutionKey(r)} value={resolutionKey(r)}>{r.width} × {r.height}</option>
            ))}
          </select>
        </label>
        <label className="editor-export-toggle">
          <input type="checkbox" checked={burnSubtitles} onChange={(e) => setBurnSubtitles(e.target.checked)} />
          <span><strong>Burn subtitles into video</strong><small>Captions are permanently visible in the MP4.</small></span>
        </label>
        <label className="editor-export-toggle">
          <input type="checkbox" checked={includeMusic} onChange={(e) => setIncludeMusic(e.target.checked)} />
          <span><strong>Include background music</strong><small>Music will play under the narration.</small></span>
        </label>
      </div>

      <div className="editor-export-formats">
        <article className="editor-export-format">
          <div className="editor-export-format-icon" aria-hidden="true">▶</div>
          <div className="editor-export-format-copy"><h3>Finished video</h3><p>MP4 video with your scenes, narration{burnSubtitles ? ", and burned-in subtitles" : ""}.</p></div>
          <div className="editor-export-format-actions">
            <button className="button button-primary" type="button" onClick={() => startExport("mp4")} disabled={pending.mp4 != null}>
              {pending.mp4 != null ? "Rendering video…" : "Create MP4"}
            </button>
            {downloadAssetId.mp4 && <a className="editor-export-download" href={`/api/projects/${projectId}/assets/${downloadAssetId.mp4}`} download>Download MP4 ↓</a>}
          </div>
        </article>
        <article className="editor-export-format">
          <div className="editor-export-format-icon editor-export-zip-icon" aria-hidden="true">↓</div>
          <div className="editor-export-format-copy"><h3>Project source files</h3><p>ZIP archive of the generated images, clips, narration, captions, and prompts.</p></div>
          <div className="editor-export-format-actions">
            <button className="button button-secondary" type="button" onClick={() => startExport("zip")} disabled={pending.zip != null}>
              {pending.zip != null ? "Preparing ZIP…" : "Create ZIP"}
            </button>
            {downloadAssetId.zip && <a className="editor-export-download" href={`/api/projects/${projectId}/assets/${downloadAssetId.zip}`} download>Download ZIP ↓</a>}
          </div>
        </article>
      </div>
    </section>
  );
}
