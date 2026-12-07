import OpenAI from "openai";
import type { ModerationProvider } from "../types";
import { ProviderError } from "../ProviderError";

/**
 * The slice of the `openai` SDK's `client.moderations.create` this adapter
 * depends on, injectable via the constructor's `client` option so
 * OpenAIModerationProvider.test.ts can prove request shape and
 * flagged/unflagged classification against a hand-built fake -- never a
 * real network call. Mirrors GeminiImageProvider.ts's `GeminiContentClient`
 * seam pattern.
 */
export interface OpenAIModerationClient {
  moderations: {
    create(req: { input: string }): Promise<{
      results: Array<{ flagged: boolean; categories: Record<string, boolean | null> }>;
    }>;
  };
}

/**
 * Real `ModerationProvider` for OpenAI's moderation endpoint
 * (ARCHITECTURE.md §12: "run user brief + prompts through OpenAI moderation
 * before generation"). `checkText` calls `client.moderations.create` and
 * maps `results[0].flagged`/`results[0].categories` (an object of
 * category->boolean|null) to `{flagged, categories}` -- the list of keys
 * whose value is `true` (a `null` category score, e.g. `illicit` under the
 * default model, is never treated as flagged).
 */
export class OpenAIModerationProvider implements ModerationProvider {
  id = "openai-moderation";
  private client: OpenAIModerationClient;

  constructor(opts: { apiKey: string; client?: OpenAIModerationClient }) {
    // `opts.client` is the unit-test seam; production always builds the
    // real SDK client here, from `opts.apiKey` only -- the key is never
    // stored anywhere else on this instance, logged, or echoed in a thrown
    // error.
    this.client = opts.client ?? (new OpenAI({ apiKey: opts.apiKey }) as unknown as OpenAIModerationClient);
  }

  async checkText(text: string): Promise<{ flagged: boolean; categories: string[] }> {
    let res: Awaited<ReturnType<OpenAIModerationClient["moderations"]["create"]>>;
    try {
      res = await this.client.moderations.create({ input: text });
    } catch {
      // Never includes the raw SDK error (which could carry request
      // metadata) or this.client's apiKey in the thrown message.
      throw new ProviderError("PROVIDER_UNAVAILABLE", "OpenAI moderation request failed");
    }

    const result = res.results[0];
    if (!result) {
      throw new ProviderError("OUTPUT_INVALID", "OpenAI moderation response contained no results");
    }

    const categories = Object.entries(result.categories)
      .filter(([, value]) => value === true)
      .map(([key]) => key);

    return { flagged: result.flagged, categories };
  }
}
