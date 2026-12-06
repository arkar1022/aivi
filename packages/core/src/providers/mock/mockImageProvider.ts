import type { ImageProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

const FIXTURE_IMAGE = Buffer.from("storyreel-mock-image-fixture");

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
      image: FIXTURE_IMAGE,
      mime: "image/png",
      meta: { mock: true, prompt: req.prompt, aspectRatio: req.aspectRatio },
      costUsd: 0,
    };
  }
}
