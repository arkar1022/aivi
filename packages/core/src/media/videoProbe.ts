import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { ProviderError } from "../providers/ProviderError";

export interface VideoProbeResult {
  durationSec: number;
  fps: number;
  width: number;
  height: number;
}

// §4.5/§8.2: "Probe with ffprobe (duration, fps, resolution)" and treat a
// 0-byte/corrupt file or a missing video stream as OUTPUT_INVALID (so the
// fallback-ladder/retry policy in §8.2-8.3 can act on it). ffprobe needs a
// real file path (not a stream) for reliable format detection, so we write
// `buffer` to a temp file first and clean it up in a `finally`.
export async function probeVideo(buffer: Buffer): Promise<VideoProbeResult> {
  const dir = join(tmpdir(), `storyreel-probe-${randomUUID()}`);
  const filePath = join(dir, "input.mp4");
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(filePath, buffer);

    const data = await new Promise<import("fluent-ffmpeg").FfprobeData>((resolve, reject) => {
      ffmpeg.ffprobe(filePath, (err, result) => {
        if (err) {
          reject(err);
        } else {
          resolve(result);
        }
      });
    }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      throw new ProviderError("OUTPUT_INVALID", `ffprobe failed: ${message}`);
    });

    const videoStream = data.streams.find((stream) => stream.codec_type === "video");
    if (!videoStream) {
      throw new ProviderError("OUTPUT_INVALID", "ffprobe found no video stream");
    }

    const durationSec = Number(data.format.duration ?? videoStream.duration);
    const width = videoStream.width;
    const height = videoStream.height;
    const fps = parseFrameRate(videoStream.r_frame_rate);

    if (!Number.isFinite(durationSec) || !width || !height || !Number.isFinite(fps)) {
      throw new ProviderError("OUTPUT_INVALID", "ffprobe returned incomplete video metadata");
    }

    return { durationSec, fps, width, height };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Parses ffprobe's `r_frame_rate` field (a rational string, e.g. "24/1" or
// "30000/1001") into a decimal frames-per-second number.
function parseFrameRate(rFrameRate: string | undefined): number {
  if (!rFrameRate) return NaN;
  const [numerator, denominator] = rFrameRate.split("/").map(Number);
  if (numerator === undefined || denominator === undefined || denominator === 0) return NaN;
  return numerator / denominator;
}
