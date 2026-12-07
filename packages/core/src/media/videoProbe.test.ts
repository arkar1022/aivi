import { execFile } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { ProviderError } from "../providers/ProviderError";
import { probeVideo } from "./videoProbe";

const execFileAsync = promisify(execFile);

// Known fixture parameters: 1s @ 24fps, 64x64, generated with real FFmpeg
// (lavfi `color` source) so the probe assertions below check against exact,
// independently-known-correct values, not values produced by the code
// under test.
const FIXTURE_DURATION_SEC = 1;
const FIXTURE_FPS = 24;
const FIXTURE_WIDTH = 64;
const FIXTURE_HEIGHT = 64;

let fixtureDir: string;
let tinyMp4: Buffer;

beforeAll(async () => {
  fixtureDir = join(tmpdir(), `storyreel-videoprobe-fixture-${Date.now()}`);
  await mkdir(fixtureDir, { recursive: true });
  const fixturePath = join(fixtureDir, "fixture.mp4");

  await execFileAsync("ffmpeg", [
    "-f",
    "lavfi",
    "-i",
    `color=c=red:s=${FIXTURE_WIDTH}x${FIXTURE_HEIGHT}:d=${FIXTURE_DURATION_SEC}:r=${FIXTURE_FPS}`,
    "-pix_fmt",
    "yuv420p",
    "-y",
    fixturePath,
  ]);

  tinyMp4 = await readFile(fixturePath);
});

afterAll(async () => {
  await rm(fixtureDir, { recursive: true, force: true });
});

describe("probeVideo", () => {
  it("reports the exact duration, fps, width and height of a real MP4 fixture", async () => {
    const result = await probeVideo(tinyMp4);
    expect(result.durationSec).toBeCloseTo(FIXTURE_DURATION_SEC, 1);
    expect(result.fps).toBe(FIXTURE_FPS);
    expect(result.width).toBe(FIXTURE_WIDTH);
    expect(result.height).toBe(FIXTURE_HEIGHT);
  });

  it("throws ProviderError with code OUTPUT_INVALID for a 0-byte/corrupt buffer", async () => {
    await expect(probeVideo(Buffer.alloc(0))).rejects.toMatchObject({
      code: "OUTPUT_INVALID",
    } satisfies Partial<ProviderError>);
  });
});
