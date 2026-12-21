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
const DEFAULT_OUTLINE_STROKE_COLOR = "#000000";
/** Reveal captions over 72% of their cue, then hold the complete sentence. */
export const SUBTITLE_WORD_REVEAL_FRACTION = 0.72;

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

/** Segment Burmese into readable words where the runtime supports it. */
export function splitSubtitleWords(text: string): string[] {
  const Segmenter = Intl.Segmenter;
  if (Segmenter) {
    const segments: string[] = [];
    for (const { segment } of new Segmenter("my", { granularity: "word" }).segment(text)) {
      if (!segment.trim() && segments.length) segments[segments.length - 1] += segment;
      else if (segment.trim()) segments.push(segment);
    }
    if (segments.length > 1) return segments;
  }
  return text.match(/\S+\s*/gu) ?? [];
}

function wrapSubtitle(text: string, maxUnits: number): string[] {
  const words = splitSubtitleWords(text);
  const lines: string[] = [];
  let line = "";
  let units = 0;
  for (const word of words) {
    const wordUnits = Math.max(1, [...word.trim()].length);
    if (line && units + wordUnits > maxUnits) {
      lines.push(line.trimEnd());
      line = word.trimStart();
      units = wordUnits;
    } else {
      line += word;
      units += wordUnits;
    }
  }
  if (line) lines.push(line);
  return lines;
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
  text = cue.text,
  offsetY = 0,
): Promise<Buffer> {
  const x = width / 2;
  const fontSize = Math.min(style.size, Math.round(width * 0.052));
  const maxUnits = Math.max(12, Math.floor(width * 0.86 / (fontSize * 0.9)));
  const lines = wrapSubtitle(text, maxUnits);
  const lineHeight = fontSize * 1.22;
  const blockHeight = lines.length * lineHeight;
  const baseY = style.position === "top" ? height * 0.08 + fontSize : height * 0.92 - blockHeight + fontSize;
  const outlineColor = style.outlineColor ?? DEFAULT_OUTLINE_STROKE_COLOR;
  const rows = lines.map((line, index) => `<text x="${x}" y="${baseY + index * lineHeight + offsetY}" text-anchor="middle" font-family="${quoteFontFamily(style.font)}" font-size="${fontSize}" fill="${style.color}" stroke="${outlineColor}" stroke-width="${style.outline}" paint-order="stroke fill">${escapeXml(line)}</text>`).join("\n");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${rows}</svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}
