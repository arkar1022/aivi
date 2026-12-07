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
 * `existingAssets` (the same `assets` list `EditorBoard`/`page.tsx` already
 * load) seeds a download link for a RENDER/ZIP asset from a prior export,
 * so a page reload doesn't lose the last export's download link. Assuming:
 * the prisma query backing `assets` has no `orderBy`/`createdAt` field to
 * pick the *newest* RENDER/ZIP asset if more than one exists -- this takes
 * the last one in array order (insertion order in practice). Risk: a
 * project with multiple past exports could show a stale link instead of the
 * newest. Verify by: adding `createdAt` to `page.tsx`'s asset `select` and
 * sorting here, if re-exporting repeatedly turns out to be common.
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

export function ExportPanel({ projectId, layout, existingAssets, exportEvent }: ExportPanelProps) {
  const resolutions = RESOLUTIONS_BY_LAYOUT[layout] ?? RESOLUTIONS_BY_LAYOUT.LANDSCAPE;
  const [resolution, setResolution] = useState<Resolution>(resolutions[0] ?? { width: 1920, height: 1080 });
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [includeMusic, setIncludeMusic] = useState(true);
  const [pending, setPending] = useState<Record<ExportKind, string | null>>({ mp4: null, zip: null });
  const [error, setError] = useState<string | null>(null);
  const [downloadAssetId, setDownloadAssetId] = useState<Record<ExportKind, string | null>>({
    mp4: existingAssets.filter((asset) => asset.kind === "RENDER").at(-1)?.id ?? null,
    zip: existingAssets.filter((asset) => asset.kind === "ZIP").at(-1)?.id ?? null,
  });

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
      const data = (await res.json()) as { jobId: string };
      setPending((prev) => ({ ...prev, [kind]: data.jobId }));
    } catch {
      setError("Network error — please try again.");
      setPending((prev) => ({ ...prev, [kind]: null }));
    }
  }

  return (
    <section>
      <h2>Export</h2>
      {error && <p role="alert">{error}</p>}

      <label>
        Resolution
        <select
          value={resolutionKey(resolution)}
          onChange={(e) => {
            const next = resolutions.find((r) => resolutionKey(r) === e.target.value);
            if (next) setResolution(next);
          }}
        >
          {resolutions.map((r) => (
            <option key={resolutionKey(r)} value={resolutionKey(r)}>
              {r.width}×{r.height}
            </option>
          ))}
        </select>
      </label>

      <label>
        Burn subtitles
        <input
          type="checkbox"
          checked={burnSubtitles}
          onChange={(e) => setBurnSubtitles(e.target.checked)}
        />
      </label>

      <label>
        Include music
        <input
          type="checkbox"
          checked={includeMusic}
          onChange={(e) => setIncludeMusic(e.target.checked)}
        />
      </label>

      <div>
        <button type="button" onClick={() => startExport("mp4")} disabled={pending.mp4 != null}>
          {pending.mp4 != null ? "Rendering…" : "Export MP4"}
        </button>
        {downloadAssetId.mp4 && (
          <a href={`/api/projects/${projectId}/assets/${downloadAssetId.mp4}`}>Download MP4</a>
        )}
      </div>

      <div>
        <button type="button" onClick={() => startExport("zip")} disabled={pending.zip != null}>
          {pending.zip != null ? "Zipping…" : "Export ZIP"}
        </button>
        {downloadAssetId.zip && (
          <a href={`/api/projects/${projectId}/assets/${downloadAssetId.zip}`}>Download ZIP</a>
        )}
      </div>
    </section>
  );
}
