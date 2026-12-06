import type { ProviderContext, TTSProvider } from "../types";
import { ProviderError } from "../ProviderError";

const FIXTURE_AUDIO = Buffer.from("storyreel-mock-audio-fixture");

/**
 * Fixture TTSProvider for MOCK_PROVIDERS=true (SKILL.md Build order step 2):
 * returns a fixture buffer after a configurable delay. Tests can queue a
 * one-shot ProviderError via `queueError` for fault-injection.
 */
export class MockTTSProvider implements TTSProvider {
  id = "mock-tts";
  private delayMs: number;
  private errorQueue: ProviderError[] = [];

  constructor(opts: { delayMs?: number } = {}) {
    this.delayMs = opts.delayMs ?? 0;
  }

  /** Test hook: next `synthesize()` call throws this error instead of succeeding. */
  queueError(code: ProviderError["code"], message = `mock ${code}`, retryAfterSec?: number): void {
    this.errorQueue.push(new ProviderError(code, message, retryAfterSec));
  }

  async synthesize(
    req: Parameters<TTSProvider["synthesize"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<TTSProvider["synthesize"]> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const nextError = this.errorQueue.shift();
    if (nextError) throw nextError;
    const words = req.text.split(/\s+/).filter(Boolean);
    const durationSec = Math.max(1, words.length * 0.3);
    const step = durationSec / Math.max(1, words.length);
    return {
      audio: FIXTURE_AUDIO,
      durationSec,
      words: words.map((text, i) => ({ text, start: i * step, end: (i + 1) * step })),
    };
  }
}
