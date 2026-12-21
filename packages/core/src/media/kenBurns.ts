import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { ProviderError } from "../providers/ProviderError";
import type { CameraMove } from "../schemas/sceneBatch";

export interface KenBurnsOptions {
  durationSec: number;
  width: number;
  height: number;
  camera?: CameraMove;
}

const KEN_BURNS_FPS = 24;
// Zoom travel for push-in / pull-out: 1.0 <-> 1.1 spread over the whole clip.
const ZOOM_RANGE = 0.1;
// Fixed zoom for pans/tilts, leaving a margin of iw/2-(iw/1.15/2) (~6.5% of
// the source) on each side for the crop window to drift into.
const PAN_ZOOM = "1.15";

// Builds the zoompan filter. No `camera` → today's expression, byte-for-byte.
// Direction convention: the move names what the CAMERA does. `pan_left`
// slides the crop window from centre to the source's left edge (x shrinks,
// so content appears to move right); `pan_right` mirrors it; `tilt_up`
// slides it to the top edge (y shrinks); `tilt_down` to the bottom edge.
export function buildKenBurnsFilter(opts: KenBurnsOptions): string {
  const totalFrames = Math.max(1, Math.round(opts.durationSec * KEN_BURNS_FPS));
  const tail = `d=${totalFrames}:s=${opts.width}x${opts.height}:fps=${KEN_BURNS_FPS}`;
  if (opts.camera === undefined) {
    return `zoompan=z='min(zoom+0.0005,1.1)':${tail}`;
  }

  const step = ZOOM_RANGE / totalFrames;
  // 0 on the first frame, 1 on the last.
  const progress = `(on/${totalFrames - 1 || 1})`;
  const cx = `(iw/2-(iw/${PAN_ZOOM}/2))`;
  const cy = `(ih/2-(ih/${PAN_ZOOM}/2))`;

  switch (opts.camera) {
    case "slow_pull_out":
      // zoompan's `zoom` starts at 1 regardless, so force 1.1 on frame 0.
      return `zoompan=z='if(eq(on,0),1.1,max(zoom-${step},1.0))':${tail}`;
    case "pan_left":
      return `zoompan=z=${PAN_ZOOM}:x='${cx}*(1-${progress})':y='${cy}':${tail}`;
    case "pan_right":
      return `zoompan=z=${PAN_ZOOM}:x='${cx}*(1+${progress})':y='${cy}':${tail}`;
    case "tilt_up":
      return `zoompan=z=${PAN_ZOOM}:x='${cx}':y='${cy}*(1-${progress})':${tail}`;
    case "tilt_down":
      return `zoompan=z=${PAN_ZOOM}:x='${cx}':y='${cy}*(1+${progress})':${tail}`;
    case "slow_push_in":
    case "static":
    case "orbit_slight":
    // SceneSubClip.camera is a free DB string, so a legacy or bad value can
    // reach here despite the type; fall back to the safest move, a push-in.
    default:
      return `zoompan=z='min(zoom+${step},1.1)':${tail}`;
  }
}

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

    const zoompan = buildKenBurnsFilter(opts);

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
