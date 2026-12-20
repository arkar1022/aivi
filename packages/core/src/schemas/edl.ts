import { z } from "zod";

// ARCHITECTURE.md §9 "Editor & EDL" -- the EDL JSON shape, transcribed
// field-for-field from the spec's own abridged example:
//
//   {
//     "version": 3, "fps": 30, "width": 1280, "height": 720,
//     "tracks": {
//       "video":    [{ "id": "v1", "assetId": "clip_01", "start": 0.0, "in": 0.0, "out": 5.0, "speed": 1.0, "transition": { "type": "crossfade", "dur": 0.3 } }],
//       "voice":    [{ "id": "a1", "assetId": "aud_01", "start": 0.1, "gainDb": 0 }],
//       "music":    [{ "id": "m1", "assetId": "music_01", "start": 0, "end": 60, "gainDb": -18, "duckUnderVoice": true }],
//       "subtitle": [{ "id": "s1", "start": 0.1, "end": 4.6, "text": "...", "style": "default" }],
//       "overlay":  [{ "id": "o1", "assetId": "logo", "start": 0, "end": 60, "x": 0.9, "y": 0.1, "scale": 0.15 }]
//     },
//     "subtitleStyles": { "default": { "font": "Noto Sans Myanmar", "size": 42, "color": "#FFFFFF", "outline": 3, "position": "bottom" } }
//   }
//
// §9 explicitly calls this example "abridged" (it's prose-adjacent JSON,
// not a full schema). This module adds exactly ONE disclosed extension
// beyond it: `freezeTailSec` on a video-track entry (see below) -- needed
// for §6.3 point 3's "hold the last frame" extend strategy, which has no
// field in §9's own example. No other field is invented.

export const edlTransitionSchema = z.object({
  // §9's own editor-features line: "transitions (cut/crossfade/fade-to-black)".
  type: z.enum(["cut", "crossfade", "fade_to_black"]),
  dur: z.number().nonnegative(),
});
export type EdlTransition = z.infer<typeof edlTransitionSchema>;

export const edlVideoClipSchema = z.object({
  id: z.string(),
  group: z.string().optional(),
  assetId: z.string(),
  start: z.number().nonnegative(),
  in: z.number().nonnegative(),
  out: z.number().nonnegative(),
  speed: z.number().positive(),
  transition: edlTransitionSchema.optional(),
  // DISCLOSED EXTENSION (not in §9's abridged example): extra seconds to
  // hold the last decoded frame after `out`, for §6.3 point 3's
  // "hold-last-frame" scene-extend strategy. Deliberate and minimal --
  // not an undocumented invention.
  freezeTailSec: z.number().nonnegative().optional(),
});
export type EdlVideoClip = z.infer<typeof edlVideoClipSchema>;

export const edlVoiceClipSchema = z.object({
  id: z.string(),
  group: z.string().optional(),
  assetId: z.string(),
  start: z.number().nonnegative(),
  gainDb: z.number(),
});
export type EdlVoiceClip = z.infer<typeof edlVoiceClipSchema>;

export const edlMusicClipSchema = z.object({
  id: z.string(),
  assetId: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  gainDb: z.number(),
  duckUnderVoice: z.boolean(),
});
export type EdlMusicClip = z.infer<typeof edlMusicClipSchema>;

export const edlSubtitleCueSchema = z.object({
  id: z.string(),
  group: z.string().optional(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  text: z.string(),
  style: z.string(),
});
export type EdlSubtitleCue = z.infer<typeof edlSubtitleCueSchema>;

export const edlOverlaySchema = z.object({
  id: z.string(),
  assetId: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  x: z.number(),
  y: z.number(),
  scale: z.number().positive(),
});
export type EdlOverlay = z.infer<typeof edlOverlaySchema>;

export const edlSubtitleStyleSchema = z.object({
  font: z.string(),
  size: z.number().positive(),
  color: z.string(),
  outline: z.number().nonnegative(),
  outlineColor: z.string().optional(),
  position: z.string(),
  animation: z.enum(["none", "slide_in", "word_by_word"]).optional(),
});
export type EdlSubtitleStyle = z.infer<typeof edlSubtitleStyleSchema>;

export const edlSchema = z.object({
  version: z.number().int(),
  fps: z.number().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  tracks: z.object({
    video: z.array(edlVideoClipSchema),
    voice: z.array(edlVoiceClipSchema),
    music: z.array(edlMusicClipSchema),
    subtitle: z.array(edlSubtitleCueSchema),
    overlay: z.array(edlOverlaySchema),
  }),
  subtitleStyles: z.record(z.string(), edlSubtitleStyleSchema),
});
export type Edl = z.infer<typeof edlSchema>;
