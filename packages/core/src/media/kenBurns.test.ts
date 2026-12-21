import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "fluent-ffmpeg";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import type { CameraMove } from "../schemas/sceneBatch";
import { buildKenBurnsFilter, renderKenBurns } from "./kenBurns";
import { probeVideo } from "./videoProbe";

let fixturePng: Buffer;

beforeAll(async () => {
  fixturePng = await sharp({
    create: { width: 96, height: 96, channels: 3, background: { r: 30, g: 60, b: 90 } },
  })
    .png()
    .toBuffer();
});

describe("renderKenBurns", () => {
  it("renders a clip whose probed duration, width and height match the requested options", async () => {
    const out = await renderKenBurns(fixturePng, { durationSec: 2, width: 128, height: 96 });
    const probed = await probeVideo(out);

    expect(Math.abs(probed.durationSec - 2)).toBeLessThanOrEqual(0.1);
    expect(probed.width).toBe(128);
    expect(probed.height).toBe(96);
  }, 20_000);

  it("keeps today's exact zoompan expression when camera is omitted", () => {
    expect(buildKenBurnsFilter({ durationSec: 2, width: 128, height: 96 })).toBe(
      "zoompan=z='min(zoom+0.0005,1.1)':d=48:s=128x96:fps=24",
    );
  });

  it("gives every camera move a distinct expression scaled to the clip's frame count", () => {
    const f = (camera: CameraMove) => buildKenBurnsFilter({ durationSec: 2, width: 128, height: 96, camera });
    const step = 0.1 / 48;

    expect(f("slow_push_in")).toBe(`zoompan=z='min(zoom+${step},1.1)':d=48:s=128x96:fps=24`);
    expect(f("static")).toBe(f("slow_push_in"));
    expect(f("orbit_slight")).toBe(f("slow_push_in"));
    expect(f("slow_pull_out")).toContain(`z='if(eq(on,0),1.1,max(zoom-${step},1.0))'`);

    const pans = (["pan_left", "pan_right", "tilt_up", "tilt_down"] as const).map(f);
    for (const p of pans) {
      expect(p).toContain("z=1.15:");
      expect(p).not.toContain("zoom+");
      expect(p).toContain("on/47");
    }
    expect(f("pan_left")).toMatch(/x='[^']*on\/47[^']*':y='\(ih\/2-\(ih\/1\.15\/2\)\)'/);
    expect(f("tilt_up")).toMatch(/x='\(iw\/2-\(iw\/1\.15\/2\)\)':y='[^']*on\/47[^']*'/);

    const all = [f("slow_push_in"), f("slow_pull_out"), ...pans];
    expect(new Set(all).size).toBe(all.length);
  });

  it("falls back to the push-in expression for an unrecognized camera string", () => {
    const f = (camera: CameraMove) => buildKenBurnsFilter({ durationSec: 2, width: 128, height: 96, camera });
    expect(f("wide" as CameraMove)).toBe(f("slow_push_in"));
  });

  it("slow_pull_out renders a first frame more zoomed-in than the last", async () => {
    // White centre square on black: zoomed in → the square fills more of the frame.
    const square = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();
    const img = await sharp({ create: { width: 192, height: 192, channels: 3, background: { r: 0, g: 0, b: 0 } } })
      .composite([{ input: square, left: 64, top: 64 }])
      .png()
      .toBuffer();
    const out = await renderKenBurns(img, { durationSec: 2, width: 192, height: 192, camera: "slow_pull_out" });

    const first = await frameMean(out, 0);
    const last = await frameMean(out, 47);
    expect(first).toBeGreaterThan(last + 2);
  }, 30_000);

  it("pan_left drifts the view toward the source's left edge", async () => {
    // Horizontal gradient, dark on the left: drifting left darkens the frame.
    const w = 192;
    const raw = Buffer.alloc(w * w * 3);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) raw.fill(Math.round((x / (w - 1)) * 255), (y * w + x) * 3, (y * w + x) * 3 + 3);
    const img = await sharp(raw, { raw: { width: w, height: w, channels: 3 } }).png().toBuffer();
    const out = await renderKenBurns(img, { durationSec: 2, width: w, height: w, camera: "pan_left" });

    const first = await frameMean(out, 0);
    const last = await frameMean(out, 47);
    expect(first).toBeGreaterThan(last + 5);
  }, 30_000);

  it("keeps the probed duration within 0.1s when a camera move is given", async () => {
    const out = await renderKenBurns(fixturePng, { durationSec: 3, width: 128, height: 96, camera: "slow_push_in" });
    const probed = await probeVideo(out);

    expect(Math.abs(probed.durationSec - 3)).toBeLessThanOrEqual(0.1);
    expect(probed.width).toBe(128);
    expect(probed.height).toBe(96);
  }, 20_000);
});

// Extracts frame `n` of an MP4 buffer to PNG and returns its mean luminance.
async function frameMean(video: Buffer, n: number): Promise<number> {
  const dir = join(tmpdir(), `storyreel-kb-test-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  try {
    const inPath = join(dir, "in.mp4");
    const outPath = join(dir, "frame.png");
    await writeFile(inPath, video);
    await new Promise<void>((resolve, reject) => {
      ffmpeg(inPath)
        .outputOptions(["-vf", `select=eq(n\\,${n})`, "-frames:v", "1"])
        .on("error", reject)
        .on("end", () => resolve())
        .save(outPath);
    });
    const stats = await sharp(await readFile(outPath)).greyscale().stats();
    return stats.channels[0]!.mean;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
