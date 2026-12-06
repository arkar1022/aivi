import type { ProviderContext, VideoProvider } from "../types";
import { ProviderError } from "../ProviderError";

const FIXTURE_VIDEO = Buffer.from("storyreel-mock-video-fixture");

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
    return {
      video: FIXTURE_VIDEO,
      seed: req.seed ?? 42,
      meta: { mock: true, prompt: req.prompt, durationSec: req.durationSec },
      costUsd: 0,
    };
  }
}
