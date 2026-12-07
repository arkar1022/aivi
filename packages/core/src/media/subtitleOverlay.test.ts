import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { EdlSubtitleCue, EdlSubtitleStyle } from "../schemas/edl";
import { renderSubtitleOverlayPng } from "./subtitleOverlay";

const WIDTH = 1280;
const HEIGHT = 720;

const defaultStyle: EdlSubtitleStyle = {
  font: "Noto Sans Myanmar",
  size: 42,
  color: "#FFFFFF",
  outline: 3,
  position: "bottom",
};

function makeCue(text: string, overrides: Partial<EdlSubtitleCue> = {}): EdlSubtitleCue {
  return { id: "s1", start: 0.1, end: 4.6, text, style: "default", ...overrides };
}

async function countNonTransparentPixelsInBand(
  png: Buffer,
  bandStart: number,
  bandEnd: number,
): Promise<number> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const rowStart = Math.floor(height * bandStart);
  const rowEnd = Math.floor(height * bandEnd);
  let count = 0;
  for (let row = rowStart; row < rowEnd; row++) {
    for (let col = 0; col < width; col++) {
      const idx = (row * width + col) * channels;
      const alpha = data[idx + channels - 1] ?? 0;
      if (alpha > 0) count++;
    }
  }
  return count;
}

describe("renderSubtitleOverlayPng", () => {
  it("renders a Burmese cue with a stacked kinzi conjunct as a valid PNG with glyphs in the bottom band", async () => {
    const cue = makeCue("မင်္ဂလာပါ");
    const out = await renderSubtitleOverlayPng(cue, defaultStyle, WIDTH, HEIGHT);

    // PNG magic bytes.
    expect(out.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");

    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(WIDTH);
    expect(meta.height).toBe(HEIGHT);

    const bottomCount = await countNonTransparentPixelsInBand(out, 2 / 3, 1);
    expect(bottomCount).toBeGreaterThan(50);
  });

  it("escapes <, & and \" in cue text without throwing, producing a non-empty valid PNG", async () => {
    const cue = makeCue('Say "hi" & <wave>');
    const out = await renderSubtitleOverlayPng(cue, defaultStyle, WIDTH, HEIGHT);

    expect(out.length).toBeGreaterThan(0);
    expect(out.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");

    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(WIDTH);
    expect(meta.height).toBe(HEIGHT);
  });

  it("places glyphs in the top band, not the bottom band, when style.position is \"top\"", async () => {
    const cue = makeCue("Hello World");
    const topStyle: EdlSubtitleStyle = { ...defaultStyle, position: "top" };
    const out = await renderSubtitleOverlayPng(cue, topStyle, WIDTH, HEIGHT);

    const topCount = await countNonTransparentPixelsInBand(out, 0, 1 / 3);
    const bottomCount = await countNonTransparentPixelsInBand(out, 2 / 3, 1);

    expect(topCount).toBeGreaterThan(50);
    expect(topCount).toBeGreaterThan(bottomCount);
  });
});
