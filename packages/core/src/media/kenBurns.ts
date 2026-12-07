import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { ProviderError } from "../providers/ProviderError";

export interface KenBurnsOptions {
  durationSec: number;
  width: number;
  height: number;
}

const KEN_BURNS_FPS = 24;

// §8.3's video-fallback-ladder last resort before a manual upload: "Ken
// Burns (FFmpeg zoompan + subtle parallax)". Renders a slow, subtle zoom-in
// over `opts.durationSec` from a single still image, sized to
// `opts.width`x`opts.height` and encoded as H.264 MP4. Both the source
// image and the rendered clip need real file paths (zoompan/libx264 need
// seekable files, not streams), so we write/read temp files and clean them
// up in a `finally`.
export async function renderKenBurns(image: Buffer, opts: KenBurnsOptions): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-kenburns-${randomUUID()}`);
  const inputPath = join(dir, "input.png");
  const outputPath = join(dir, "output.mp4");
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(inputPath, image);

    const totalFrames = Math.max(1, Math.round(opts.durationSec * KEN_BURNS_FPS));
    const zoompan = `zoompan=z='min(zoom+0.0005,1.1)':d=${totalFrames}:s=${opts.width}x${opts.height}:fps=${KEN_BURNS_FPS}`;

    await new Promise<void>((resolve, reject) => {
      ffmpeg(inputPath)
        .inputOptions(["-loop", "1"])
        .videoFilters(zoompan)
        .outputOptions(["-t", String(opts.durationSec), "-pix_fmt", "yuv420p"])
        .videoCodec("libx264")
        .noAudio()
        .on("error", (err: Error) => reject(err))
        .on("end", () => resolve())
        .save(outputPath);
    }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      throw new ProviderError("OUTPUT_INVALID", `Ken Burns render failed: ${message}`);
    });

    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
