import type { ModerationProvider } from "../types";

/**
 * Fixture ModerationProvider for MOCK_PROVIDERS=true: always returns
 * `{flagged: false, categories: []}` by default -- never blocks a test or
 * local dev run that isn't specifically testing the moderation-blocked
 * path. A test needing a flagged response sets `forceResult` (constructor
 * option or the settable property) instead of flipping `MOCK_PROVIDERS` or
 * making a real network call.
 */
export class MockModerationProvider implements ModerationProvider {
  id = "mock-moderation";
  forceResult: { flagged: boolean; categories: string[] } | null;

  constructor(opts: { forceResult?: { flagged: boolean; categories: string[] } } = {}) {
    this.forceResult = opts.forceResult ?? null;
  }

  async checkText(_text: string, _ctx?: { log: unknown }): Promise<{ flagged: boolean; categories: string[] }> {
    return this.forceResult ?? { flagged: false, categories: [] };
  }
}
