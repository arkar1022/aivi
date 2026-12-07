import sharp from "sharp";
import type { ImageProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

// A real, sharp-decodable PNG (not just bytes labeled `image/png`) -- every
// real pipeline stage downstream of an ImageProvider (crop/resize via
// `cropResizeToSize`/`generateThumbnail`, both sharp-based) needs to be able
// to actually decode this buffer. Built once, lazily, and cached: this
// module is a fixture, not a real generation call, so there's no per-call
// cost concern to amortize beyond "don't redo it every test."
let fixtureImagePromise: Promise<Buffer> | undefined;
function fixtureImage(): Promise<Buffer> {
  fixtureImagePromise ??= sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 200, b: 200 } },
  })
    .png()
    .toBuffer();
  return fixtureImagePromise;
}

/**
 * Fixture ImageProvider for MOCK_PROVIDERS=true (SKILL.md Build order step 2):
 * returns a fixture buffer after a configurable delay. Tests can queue a
 * one-shot ProviderError via `queueError` for fault-injection.
 */
export class MockImageProvider implements ImageProvider {
  id = "mock-image";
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
    req: Parameters<ImageProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<ImageProvider["generate"]> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const nextError = this.errorQueue.shift();
    if (nextError) throw nextError;
    return {
      image: await fixtureImage(),
      mime: "image/png",
      meta: { mock: true, prompt: req.prompt, aspectRatio: req.aspectRatio },
      costUsd: 0,
    };
  }
}
