"use client";

import { useState } from "react";
import type { EditorAssetSummary } from "./types";

/**
 * `/projects/:id/editor` media library panel (M6 Editor Task 4's "replace
 * media from asset library (all takes + uploads), add new media (image
 * becomes Ken Burns clip)" -- §9's editor-features line).
 *
 * Lists the project's assets (passed down as the `assets` prop
 * `EditorBoard`/`page.tsx` already load -- `GET /api/projects/:id` does
 * NOT currently include assets at all, only `characters`/`scenes`/
 * `references` (`apps/web/src/app/api/projects/[id]/route.ts`), so this
 * panel is not widened to fetch there itself; see this task's receipt
 * residual), grouped by `kind`.
 *
 * "Armed for replace" is owned by `EditorBoard` (a track entry the user
 * picked to swap media for) and passed in as `armed`; clicking an asset
 * while armed calls `onPick(armed, asset.id)` so `EditorBoard` can dispatch
 * its own `createSwapAssetCommand` through the shared `useEdlHistory`
 * instance.
 *
 * "Add from image" posts to this task's own `media/ken-burns` route and
 * appends the result to the library list optimistically (local state --
 * no refetch route exists to append from, per the residual above).
 */

export type MediaLibraryAsset = EditorAssetSummary;

export interface ArmedReplaceTarget {
  trackKind: "video" | "voice" | "music" | "overlay";
  entryId: string;
}

interface MediaLibraryPanelProps {
  projectId: string;
  assets: MediaLibraryAsset[];
  armed: ArmedReplaceTarget | null;
  onPick: (armed: ArmedReplaceTarget, assetId: string) => void;
}

const IMAGE_KINDS = ["SCENE_IMAGE", "SCENE_IMAGE_PROCESSED", "CHARACTER_IMAGE", "REFERENCE", "UPLOAD"];

export function MediaLibraryPanel({ projectId, assets, armed, onPick }: MediaLibraryPanelProps) {
  const [extraAssets, setExtraAssets] = useState<MediaLibraryAsset[]>([]);
  const [selectedImageId, setSelectedImageId] = useState("");
  const [durationSec, setDurationSec] = useState(3);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allAssets = [...assets, ...extraAssets];
  const imageAssets = allAssets.filter((asset) => IMAGE_KINDS.includes(asset.kind));
  const grouped = new Map<string, MediaLibraryAsset[]>();
  for (const asset of allAssets) {
    const list = grouped.get(asset.kind) ?? [];
    list.push(asset);
    grouped.set(asset.kind, list);
  }

  async function handleAddFromImage() {
    if (!selectedImageId) return;
    setError(null);
    setWorking(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/media/ken-burns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetId: selectedImageId, durationSec }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed: ${res.status}`);
        return;
      }
      const data = (await res.json()) as { assetId: string };
      setExtraAssets((prev) => [...prev, { id: data.assetId, kind: "CLIP", durationSec }]);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <section>
      <h2>Media library</h2>
      {error && <p role="alert">{error}</p>}
      {armed && <p>Pick an asset to replace the armed {armed.trackKind} entry.</p>}

      <div>
        <select value={selectedImageId} onChange={(e) => setSelectedImageId(e.target.value)}>
          <option value="">Select an image…</option>
          {imageAssets.map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.kind} · {asset.id}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={0.1}
          step={0.1}
          value={durationSec}
          onChange={(e) => setDurationSec(Number(e.target.value))}
        />
        <button type="button" onClick={handleAddFromImage} disabled={working || !selectedImageId}>
          {working ? "Rendering…" : "Add from image"}
        </button>
      </div>

      {Array.from(grouped.entries()).map(([kind, kindAssets]) => (
        <div key={kind}>
          <h3>{kind}</h3>
          <ul>
            {kindAssets.map((asset) => (
              <li key={asset.id}>
                <button
                  type="button"
                  disabled={!armed}
                  onClick={() => armed && onPick(armed, asset.id)}
                >
                  {asset.id}
                  {asset.durationSec != null ? ` (${asset.durationSec.toFixed(2)}s)` : ""}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
