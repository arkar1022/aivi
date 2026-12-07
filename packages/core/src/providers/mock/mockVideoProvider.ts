import sharp from "sharp";
import type { ProviderContext, VideoProvider } from "../types";
import { ProviderError } from "../ProviderError";
import { renderKenBurns } from "../../media/kenBurns";

/**
 * A real, ffprobe-decodable MP4 -- not just bytes labeled as one. Every real
 * pipeline stage downstream of a VideoProvider (`videoClip.ts`'s own
 * `probeVideo` validation, run against every take including a mock one) needs
 * to be able to actually decode this buffer; a plain text placeholder fails
 * ffprobe outright (`OUTPUT_INVALID`, exhausting `videoClip.ts`'s one
 * repair-retry on an identical failure both times). Built once per
 * (durationSec, width, height) combination actually requested -- reuses
 * `renderKenBurns` (a real still image through the real local ffmpeg
 * binary) over a tiny solid-color `sharp`-generated source image, so the
 * result's own probed duration/size genuinely matches what the caller asked
 * for, not just "some real video."
 */
const fixtureVideoCache = new Map<string, Promise<Buffer>>();
async function fixtureVideo(durationSec: number, width: number, height: number): Promise<Buffer> {
  const key = `${durationSec}x${width}x${height}`;
  let cached = fixtureVideoCache.get(key);
  if (!cached) {
    cached = (async () => {
      const stillImage = await sharp({
        create: { width, height, channels: 3, background: { r: 120, g: 120, b: 120 } },
      })
        .png()
        .toBuffer();
      return renderKenBurns(stillImage, { durationSec, width, height });
    })();
    fixtureVideoCache.set(key, cached);
  }
  return cached;
}

/**
 * Fixture VideoProvider for MOCK_PROVIDERS=true (SKILL.md Build order step 2):
 * returns a fixture buffer after a configurable delay. Tests can queue a
 * one-shot ProviderError via `queueError` for fault-injection.
 */
export class MockVideoProvider implements VideoProvider {
  id = "mock-video";
  sizes = {
    landscape: { w: 832, h: 480 },
    portrait: { w: 480, h: 832 },
    square: { w: 640, h: 640 },
  };
  private delayMs: number;
  private errorQueue: ProviderError[] = [];

  constructor(opts: { delayMs?: number } = {}) {
    this.delayMs = opts.delayMs ?? 0;
  }

  /** Test hook: next `generate()` call throws this error instead of succeeding. */
  queueError(code: ProviderError["code"], message = `mock ${code}`, retryAfterSec?: number): void {
    this.errorQueue.push(new ProviderError(code, message, retryAfterSec));
  }

  async generate(
    req: Parameters<VideoProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<VideoProvider["generate"]> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const nextError = this.errorQueue.shift();
    if (nextError) throw nextError;
    const size = this.sizes.landscape;
    return {
      video: await fixtureVideo(req.durationSec, size.w, size.h),
      seed: req.seed ?? 42,
      meta: { mock: true, prompt: req.prompt, durationSec: req.durationSec },
      costUsd: 0,
    };
  }
}
