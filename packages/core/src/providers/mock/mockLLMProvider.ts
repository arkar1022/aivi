import type { ZodType } from "zod";
import type { LLMProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

/**
 * Fixture LLMProvider for MOCK_PROVIDERS=true (SKILL.md Build order step 2):
 * returns a fixture JSON value (validated by the caller's zod schema, per
 * SKILL.md non-negotiable #8) after a configurable delay. Tests can queue a
 * one-shot ProviderError via `queueError` for fault-injection, or supply a
 * `nextResult` factory so a given test can control the fixture shape.
 */
export class MockLLMProvider implements LLMProvider {
  id = "mock-llm";
  private delayMs: number;
  private errorQueue: ProviderError[] = [];
  private resultQueue: unknown[] = [];

  constructor(opts: { delayMs?: number } = {}) {
    this.delayMs = opts.delayMs ?? 0;
  }

  /** Test hook: next `json()` call throws this error instead of succeeding. */
  queueError(code: ProviderError["code"], message = `mock ${code}`, retryAfterSec?: number): void {
    this.errorQueue.push(new ProviderError(code, message, retryAfterSec));
  }

  /** Test hook: next `json()` call resolves with this value instead of the schema default. */
  queueResult(value: unknown): void {
    this.resultQueue.push(value);
  }

  async json<T>(
    req: { system: string; input: unknown[]; schemaName: string; schema: object; zod: ZodType<T> },
    _ctx: ProviderContext,
  ): Promise<T> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const nextError = this.errorQueue.shift();
    if (nextError) throw nextError;
    const queued = this.resultQueue.shift();
    if (queued !== undefined) {
      const parsed = req.zod.safeParse(queued);
      if (!parsed.success) throw new ProviderError("OUTPUT_INVALID", parsed.error.message);
      return parsed.data;
    }
    const fallback = req.zod.safeParse({});
    if (fallback.success) return fallback.data;
    throw new ProviderError(
      "OUTPUT_INVALID",
      `mock-llm has no fixture for schema "${req.schemaName}"; call queueResult() first`,
    );
  }
}
