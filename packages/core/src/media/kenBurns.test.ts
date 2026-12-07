import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { renderKenBurns } from "./kenBurns";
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
});
