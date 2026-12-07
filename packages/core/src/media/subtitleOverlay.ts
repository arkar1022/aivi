import sharp from "sharp";
import type { EdlSubtitleCue, EdlSubtitleStyle } from "../schemas/edl";

// §9's abridged `subtitleStyles.default` example (`font: "Noto Sans
// Myanmar", size: 42, color: "#FFFFFF", outline: 3, position: "bottom"`)
// is the contract this renders. This dev machine's Homebrew FFmpeg has no
// `ass`/`subtitles`/`drawtext` filter compiled in (confirmed via
// `ffmpeg -filters` -- no libass/libfreetype), so subtitle burn-in can't go
// through FFmpeg's text filters. Instead each cue is pre-rendered here as a
// transparent PNG by having `sharp` rasterize an SVG `<text>` element --
// already confirmed (via a real test render of "မင်္ဂလာပါ") to shape
// stacked Myanmar conjuncts correctly, not tofu boxes, using the system's
// installed Noto Sans Myanmar font. A later task composites these PNGs
// onto the video via FFmpeg's `overlay` filter with time-gating.
//
// A dark stroke rendered behind the fill (`paint-order="stroke fill"`,
// `stroke-width` from `style.outline`) approximates the outlined-text look
// a real subtitle renderer (libass) would give for free.
const OUTLINE_STROKE_COLOR = "#000000";

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch] ?? ch);
}

// `font-family` must be quoted when it contains a space (e.g. "Noto Sans
// Myanmar") so the SVG attribute parses it as one family name, not three.
function quoteFontFamily(font: string): string {
  const escaped = font.replace(/"/g, "&quot;");
  return /\s/.test(font) ? `&quot;${escaped}&quot;` : escaped;
}

function verticalPosition(position: string, height: number): number {
  // Any unrecognized `style.position` falls back to "bottom" rather than
  // throwing -- the brief's explicit tolerance for a free-text EDL field.
  if (position === "top") {
    return height * 0.1;
  }
  return height * 0.9;
}

/**
 * Renders a single subtitle cue as a transparent PNG via `sharp` rasterizing
 * an SVG `<text>` element, sized to `width`x`height` (the EDL frame size).
 * See the module comment above for why this replaces FFmpeg's text filters.
 */
export async function renderSubtitleOverlayPng(
  cue: EdlSubtitleCue,
  style: EdlSubtitleStyle,
  width: number,
  height: number,
): Promise<Buffer> {
  const x = width / 2;
  const y = verticalPosition(style.position, height);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<text x="${x}" y="${y}" text-anchor="middle" font-family="${quoteFontFamily(style.font)}" font-size="${style.size}" fill="${style.color}" stroke="${OUTLINE_STROKE_COLOR}" stroke-width="${style.outline}" paint-order="stroke fill">${escapeXml(cue.text)}</text>
</svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}
