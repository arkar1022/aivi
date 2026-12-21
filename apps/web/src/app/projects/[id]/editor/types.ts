/**
 * `/projects/:id/editor` shared types. `EditorBoard.tsx`, `MediaLibraryPanel.tsx`
 * and `MusicPanel.tsx` all receive the same `page.tsx`-sourced `assets` prop
 * shape -- defined once here instead of three byte-identical local
 * declarations (`AssetSummary` / `MediaLibraryAsset` / `MusicLibraryAsset`).
 */
export interface EditorAssetSummary {
  id: string;
  kind: string;
  durationSec: number | null;
  createdAt?: string;
}
