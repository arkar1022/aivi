import type { Layout } from "../schemas/enums";

// ARCHITECTURE.md §7's Layout -> Gemini aspectRatio table, as typed config
// instead of hard-coded per call site. Keys off the same three values as
// ImageProvider.generate's `aspectRatio` (packages/core/src/providers/types.ts).
export const GEMINI_ASPECT_RATIO_BY_LAYOUT: Record<Layout, "16:9" | "9:16" | "1:1"> = {
  LANDSCAPE: "16:9",
  PORTRAIT: "9:16",
  SQUARE: "1:1",
};

export type PixelSize = { w: number; h: number };

// ARCHITECTURE.md §7's video input size table, transcribed exactly:
// Landscape 832x480 / 1280x720, Portrait 480x832 / 720x1280,
// Square 640x640 / 960x960.
// All sizes are multiples of 16, per §7's own note.
export const VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER: Record<
  Layout,
  { hfSpace480p: PixelSize; provider720p: PixelSize }
> = {
  LANDSCAPE: {
    hfSpace480p: { w: 832, h: 480 },
    provider720p: { w: 1280, h: 720 },
  },
  PORTRAIT: {
    hfSpace480p: { w: 480, h: 832 },
    provider720p: { w: 720, h: 1280 },
  },
  SQUARE: {
    hfSpace480p: { w: 640, h: 640 },
    provider720p: { w: 960, h: 960 },
  },
};
