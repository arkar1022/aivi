import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { cropResizeToSize, generateThumbnail, normalizeToPng } from "./imageProcessing";

let solidColorPng: Buffer;
// Non-square fixture so cropResizeToSize to a non-matching aspect ratio has
// an overflowing dimension to actually crop.
let wideJpeg: Buffer;

beforeAll(async () => {
  solidColorPng = await sharp({
    create: { width: 100, height: 100, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .png()
    .toBuffer();

  wideJpeg = await sharp({
    create: { width: 200, height: 100, channels: 3, background: { r: 200, g: 100, b: 50 } },
  })
    .jpeg()
    .toBuffer();
});

describe("normalizeToPng", () => {
  it("converts a non-PNG buffer to PNG, preserving dimensions", async () => {
    const out = await normalizeToPng(wideJpeg);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(200);
    expect(meta.height).toBe(100);
  });

  it("round-trips an already-PNG buffer as PNG", async () => {
    const out = await normalizeToPng(solidColorPng);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("png");
  });
});

describe("generateThumbnail", () => {
  it("bounds the longest side to maxDimension without cropping (fit: inside)", async () => {
    const out = await generateThumbnail(wideJpeg, 50);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(50);
    expect(meta.height).toBe(25);
  });

  it("defaults maxDimension to 320", async () => {
    const out = await generateThumbnail(solidColorPng);
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(320);
    expect(meta.height).toBe(320);
  });
});

describe("cropResizeToSize", () => {
  it("produces exactly the requested w x h for a matching-aspect-ratio input", async () => {
    const out = await cropResizeToSize(solidColorPng, { w: 64, h: 64 });
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(64);
    expect(meta.height).toBe(64);
  });

  it("produces exactly the requested w x h for a non-matching-aspect-ratio input (center-crop)", async () => {
    // wideJpeg is 200x100 (2:1); target is 480x832 (portrait, §7's Portrait
    // hfSpace480p size) -- aspect ratios do not match, so fit: cover must
    // crop, not letterbox.
    const out = await cropResizeToSize(wideJpeg, { w: 480, h: 832 });
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(480);
    expect(meta.height).toBe(832);
  });
});
