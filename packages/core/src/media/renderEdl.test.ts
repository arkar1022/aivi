import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpeg from "fluent-ffmpeg";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import type { Edl } from "../schemas/edl";
import { buildFilterComplex, renderEdl } from "./renderEdl";
import { probeVideo } from "./videoProbe";

const execFileAsync = promisify(execFile);

const WIDTH = 160;
const HEIGHT = 90;

// --- Fixture generation (beforeAll, real local ffmpeg via lavfi, no network) ---
//
// Fixture generation shells out to the real `ffmpeg` binary directly
// (rather than going through fluent-ffmpeg) because fluent-ffmpeg 2.1.3's
// own `-formats` output parser mis-parses this Homebrew build's "D d lavfi"
// line (it has an extra device-flag column fluent-ffmpeg's regex doesn't
// expect) and wrongly reports "Input format lavfi is not available" --
// purely a fixture-setup workaround; `renderEdl.ts` itself never uses `-f
// lavfi` and is unaffected.

async function generateColorClip(color: string, durationSec: number): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-fixture-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const outputPath = join(dir, "clip.mp4");
  try {
    await execFileAsync("ffmpeg", [
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=${WIDTH}x${HEIGHT}:d=${durationSec}`,
      "-r",
      "24",
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-an",
      outputPath,
    ]);
    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function generateToneClip(frequency: number, durationSec: number): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-fixture-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const outputPath = join(dir, "tone.wav");
  try {
    await execFileAsync("ffmpeg", [
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${frequency}:duration=${durationSec}`,
      "-ar",
      "44100",
      outputPath,
    ]);
    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function probeStreamTypes(mp4: Buffer): Promise<string[]> {
  const dir = join(tmpdir(), `storyreel-probe-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, "input.mp4");
  try {
    await writeFile(filePath, mp4);
    const data = await new Promise<import("fluent-ffmpeg").FfprobeData>((resolve, reject) => {
      ffmpeg.ffprobe(filePath, (err, result) => (err ? reject(err) : resolve(result)));
    });
    return data.streams.map((s) => s.codec_type ?? "").filter(Boolean);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function extractFramePng(mp4: Buffer, atSec: number): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-frame-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const inputPath = join(dir, "input.mp4");
  const outputPath = join(dir, "frame.png");
  try {
    await writeFile(inputPath, mp4);
    await new Promise<void>((resolve, reject) => {
      ffmpeg(inputPath)
        .seekInput(atSec)
        .outputOptions(["-frames:v", "1"])
        .on("error", (err: Error) => reject(err))
        .on("end", () => resolve())
        .save(outputPath);
    });
    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Counts pixels in the bottom quarter of the frame whose RGB differs from
// `background` by more than a small threshold -- proof the subtitle PNG was
// actually composited (non-background glyph pixels), not merely that an
// overlay filter was present in the graph.
async function countNonBackgroundPixelsInBottomBand(
  png: Buffer,
  background: [number, number, number],
): Promise<number> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const rowStart = Math.floor(height * 0.75);
  let count = 0;
  for (let row = rowStart; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const idx = (row * width + col) * channels;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;
      const diff = Math.abs(r - background[0]) + Math.abs(g - background[1]) + Math.abs(b - background[2]);
      if (diff > 60) count++;
    }
  }
  return count;
}

let redClip: Buffer;
let blueClip: Buffer;
let voiceTone: Buffer;
let musicTone: Buffer;

// video1 (red, speed 1.0, in=0/out=2) -> 2s; video2 (blue, speed 0.8,
// in=0/out=2) -> effectiveDurationSec (assembleEdl.ts's own formula)
// (2-0)/0.8 = 2.5s. Total EDL timeline = 4.5s. Subtitle cue sits inside the
// blue segment (timeline [2, 4.5)) so its midpoint frame's background is a
// known, pure color to diff against.
const TOTAL_DURATION_SEC = 4.5;

function buildEdl(): Edl {
  return {
    version: 3,
    fps: 24,
    width: WIDTH,
    height: HEIGHT,
    tracks: {
      video: [
        { id: "v1", assetId: "video-red", start: 0, in: 0, out: 2, speed: 1.0 },
        { id: "v2", assetId: "video-blue", start: 2, in: 0, out: 2, speed: 0.8 },
      ],
      voice: [{ id: "a1", assetId: "voice-1", start: 0, gainDb: 0 }],
      music: [{ id: "m1", assetId: "music-1", start: 0, end: TOTAL_DURATION_SEC, gainDb: -18, duckUnderVoice: true }],
      subtitle: [{ id: "s1", start: 2.5, end: 3.5, text: "မင်္ဂလာပါ", style: "default" }],
      overlay: [],
    },
    subtitleStyles: {
      default: { font: "Noto Sans Myanmar", size: 20, color: "#FFFFFF", outline: 2, position: "bottom" },
    },
  };
}

async function resolveAsset(assetId: string): Promise<Buffer> {
  const map: Record<string, Buffer> = {
    "video-red": redClip,
    "video-blue": blueClip,
    "voice-1": voiceTone,
    "music-1": musicTone,
  };
  const buf = map[assetId];
  if (!buf) throw new Error(`unknown test asset ${assetId}`);
  return buf;
}

beforeAll(async () => {
  [redClip, blueClip, voiceTone, musicTone] = await Promise.all([
    generateColorClip("red", 2),
    generateColorClip("blue", 2),
    generateToneClip(440, TOTAL_DURATION_SEC),
    generateToneClip(220, TOTAL_DURATION_SEC),
  ]);
}, 30_000);

describe("renderEdl", () => {
  it("renders a valid MP4 with both video and audio streams whose duration matches the EDL's total effective duration", async () => {
    const out = await renderEdl(buildEdl(), resolveAsset);

    const probed = await probeVideo(out);
    expect(Math.abs(probed.durationSec - TOTAL_DURATION_SEC)).toBeLessThanOrEqual(1);
    expect(probed.width).toBe(WIDTH);
    expect(probed.height).toBe(HEIGHT);

    const streamTypes = await probeStreamTypes(out);
    expect(streamTypes).toContain("video");
    expect(streamTypes).toContain("audio");
  }, 60_000);

  it("composites the subtitle PNG onto the video -- the midpoint frame has non-background pixels in the bottom band", async () => {
    const out = await renderEdl(buildEdl(), resolveAsset);
    const frame = await extractFramePng(out, 3.0);

    const nonBackgroundCount = await countNonBackgroundPixelsInBottomBand(frame, [0, 0, 255]);
    expect(nonBackgroundCount).toBeGreaterThan(20);
  }, 60_000);

  it("omits the subtitle overlay when burnSubtitles is false -- the same frame shows only the background clip's solid color", async () => {
    const out = await renderEdl(buildEdl(), resolveAsset, { burnSubtitles: false });
    const frame = await extractFramePng(out, 3.0);

    const nonBackgroundCount = await countNonBackgroundPixelsInBottomBand(frame, [0, 0, 255]);
    expect(nonBackgroundCount).toBeLessThan(5);
  }, 60_000);

  it("burns the progressively revealed word-by-word caption into the MP4", async () => {
    const edl = buildEdl();
    edl.subtitleStyles.default = {
      ...edl.subtitleStyles.default!,
      animation: "word_by_word",
    };
    const out = await renderEdl(edl, resolveAsset);
    const frame = await extractFramePng(out, 3.0);
    const nonBackgroundCount = await countNonBackgroundPixelsInBottomBand(frame, [0, 0, 255]);
    expect(nonBackgroundCount).toBeGreaterThan(20);
  }, 60_000);

  it("fits lower-resolution clips to the EDL frame before placing subtitles", async () => {
    const edl = buildEdl();
    edl.width = WIDTH * 2;
    edl.height = HEIGHT * 2;
    const out = await renderEdl(edl, resolveAsset, { resolution: { width: WIDTH * 2, height: HEIGHT * 2 } });
    const frame = await extractFramePng(out, 3.0);
    const meta = await sharp(frame).metadata();
    expect(meta.width).toBe(WIDTH * 2);
    expect(meta.height).toBe(HEIGHT * 2);
    const nonBackgroundCount = await countNonBackgroundPixelsInBottomBand(frame, [0, 0, 255]);
    expect(nonBackgroundCount).toBeGreaterThan(20);
  }, 60_000);

  it("includeMusic: false changes the real rendered output (shorter/smaller than the with-music render)", async () => {
    const withMusic = await renderEdl(buildEdl(), resolveAsset);
    const withoutMusic = await renderEdl(buildEdl(), resolveAsset, { includeMusic: false });

    // Both should still probe as valid MP4s with matching video duration --
    // only the audio graph differs (no sidechaincompress/second amix leg).
    const probedWithout = await probeVideo(withoutMusic);
    expect(Math.abs(probedWithout.durationSec - TOTAL_DURATION_SEC)).toBeLessThanOrEqual(1);
    expect(withMusic.length).not.toBe(withoutMusic.length);
  }, 60_000);

  it("buildFilterComplex: includeMusic false omits every music-related filter; true includes sidechaincompress for a ducked entry", () => {
    const edl = buildEdl();
    const assetInputIndex = new Map<string, number>([
      ["video-red", 0],
      ["video-blue", 1],
      ["voice-1", 2],
      ["music-1", 3],
    ]);

    const withoutMusic = buildFilterComplex(edl, assetInputIndex, [], {
      burnSubtitles: false,
      includeMusic: false,
    });
    expect(withoutMusic.filterComplex).not.toContain("music");
    expect(withoutMusic.filterComplex).not.toContain("sidechaincompress");

    const withMusic = buildFilterComplex(edl, assetInputIndex, [], {
      burnSubtitles: false,
      includeMusic: true,
    });
    expect(withMusic.filterComplex).toContain("[music");
    expect(withMusic.filterComplex).toContain("sidechaincompress");
  });
});
