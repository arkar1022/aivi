"use client";

import type { Edl, EdlSubtitleStyle } from "@storyreel/core";
import type { EdlCommand } from "./useEdlHistory";

/**
 * `/projects/:id/editor` subtitle style panel (M6 Editor Task 4's "text/
 * subtitle editing" -- §9's editor-features line, `subtitleStyles.default`
 * -- exact shape from `packages/core/src/schemas/edl.ts`'s
 * `edlSubtitleStyleSchema`: `font`/`size`/`color`/`outline`/`position`).
 *
 * Font is a short fixed `<select>` (not free text) -- §9/§10 both name
 * "Noto Sans Myanmar" as the font the render pipeline's `ass` filter
 * fontsdir ships and libass/HarfBuzz shapes Myanmar correctly with, so a
 * free-text font name could silently break Burmese subtitle shaping at
 * render time with no warning in the editor.
 */

const FONT_OPTIONS = ["Noto Sans Myanmar", "Noto Sans", "Arial", "Roboto"];
const POSITION_OPTIONS = ["bottom", "top"];
const ANIMATION_OPTIONS = ["none", "slide_in", "word_by_word"] as const;

interface SubtitleStylePanelProps {
  style: EdlSubtitleStyle;
  dispatch: (command: EdlCommand) => void;
}

/** Replaces `subtitleStyles.default` wholesale -- the only style key §9's example shows. */
export function createSetSubtitleStyleCommand(
  from: EdlSubtitleStyle,
  to: EdlSubtitleStyle,
): EdlCommand {
  function setStyle(edl: Edl, style: EdlSubtitleStyle): Edl {
    return {
      ...edl,
      subtitleStyles: { ...edl.subtitleStyles, default: style },
    };
  }

  return {
    apply: (edl) => setStyle(edl, to),
    invert: (edl) => setStyle(edl, from),
  };
}

export function SubtitleStylePanel({ style, dispatch }: SubtitleStylePanelProps) {
  function update(field: keyof EdlSubtitleStyle, value: string | number) {
    dispatch(createSetSubtitleStyleCommand(style, { ...style, [field]: value }));
  }

  return (
    <section className="editor-inspector-card editor-subtitle-settings">
      <div className="editor-section-heading"><div><span className="editor-section-kicker">CAPTIONS</span><h2>Subtitle style</h2></div></div>
      <label>
        Font
        <select value={style.font} onChange={(e) => update("font", e.target.value)}>
          {FONT_OPTIONS.map((font) => (
            <option key={font} value={font}>
              {font}
            </option>
          ))}
        </select>
      </label>
      <label>
        Size
        <input
          type="number"
          min={1}
          value={style.size}
          onChange={(e) => {
            const value = Number(e.target.value);
            if (!Number.isNaN(value)) update("size", value);
          }}
        />
      </label>
      <label>
        Text color
        <input type="color" value={style.color} onChange={(e) => update("color", e.target.value)} />
      </label>
      <label>
        Outline
        <input
          type="number"
          min={0}
          value={style.outline}
          onChange={(e) => {
            const value = Number(e.target.value);
            if (!Number.isNaN(value)) update("outline", value);
          }}
        />
      </label>
      <label>
        Outline color
        <input type="color" value={style.outlineColor ?? "#000000"} onChange={(e) => update("outlineColor", e.target.value)} />
      </label>
      <label>
        Position
        <select value={style.position} onChange={(e) => update("position", e.target.value)}>
          {POSITION_OPTIONS.map((position) => (
            <option key={position} value={position}>
              {position}
            </option>
          ))}
        </select>
      </label>
      <label>
        Animation
        <select value={style.animation ?? "none"} onChange={(e) => update("animation", e.target.value)}>
          {ANIMATION_OPTIONS.map((animation) => <option key={animation} value={animation}>{animation === "none" ? "None" : animation === "slide_in" ? "Slide in" : "Word by word"}</option>)}
        </select>
      </label>
    </section>
  );
}
