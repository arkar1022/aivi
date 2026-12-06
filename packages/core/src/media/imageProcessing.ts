import sharp from "sharp";
import type { PixelSize } from "./sizes";

// Normalizes any image buffer sharp can read into a PNG buffer.
export async function normalizeToPng(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer).png().toBuffer();
}

// Generates a thumbnail, bounded to maxDimension on its longest side,
// preserving aspect ratio ("fit: inside" never crops).
export async function generateThumbnail(buffer: Buffer, maxDimension = 320): Promise<Buffer> {
  return sharp(buffer)
    .resize({ width: maxDimension, height: maxDimension, fit: "inside" })
    .png()
    .toBuffer();
}

// Crops/resizes to an exact target size with smart center-crop (§7's
// "pre-crop ... center-weighted"): `fit: cover` fills the target box,
// cropping whichever dimension overflows, centered.
export async function cropResizeToSize(buffer: Buffer, target: PixelSize): Promise<Buffer> {
  return sharp(buffer)
    .resize(target.w, target.h, { fit: "cover", position: "centre" })
    .toBuffer();
}
