import type { ZodType } from "zod";
import type { LLMProvider, ProviderContext } from "./types";
import { runWithProviders } from "../pipeline/runWithProviders";

/**
 * Wraps an ordered list of `LLMProvider`s into one `LLMProvider`, trying
 * each in turn via `runWithProviders`'s own fallback-eligible-error ladder
 * (a real outage/quota/auth failure on one provider moves to the next; a
 * malformed-request bug surfaces as the terminal `BAD_INPUT` code instead
 * of silently retrying on the other provider and masking the bug -- see
 * `runWithProviders.ts`'s own `TERMINAL_CODES`/`IMMEDIATE_FALLBACK_CODES`).
 *
 * Every call site (`storyPlan.ts`, `sceneScript.ts`, `ttsFitCheck.ts`) only
 * ever held a single `LLMProvider` instance and called `.json()` on it
 * directly; this composite keeps that exact call shape unchanged while
 * adding a real ladder behind it. `lastProviderId` records which inner
 * provider's call actually succeeded, read by each call site right after
 * `.json()` returns so the job/asset can be labelled with the real model
 * that wrote it (e.g. "gemini" vs "openai") rather than assuming whichever
 * provider is first in the list.
 */
export class FallbackLLMProvider implements LLMProvider {
  id: string;
  lastProviderId: string | null = null;
  private providers: LLMProvider[];

  constructor(providers: LLMProvider[]) {
    if (providers.length === 0) {
      throw new Error("FallbackLLMProvider requires at least one provider");
    }
    this.providers = providers;
    // Best-effort static label for callers that only read `.id` once at
    // construction time; `lastProviderId` is the accurate per-call label.
    this.id = providers.map((p) => p.id).join("|");
  }

  async json<T>(
    req: { system: string; input: unknown[]; schemaName: string; schema: object; zod: ZodType<T> },
    ctx: ProviderContext,
  ): Promise<T> {
    return runWithProviders({
      jobKind: "llm",
      providers: this.providers,
      call: async (provider) => {
        const result = await provider.json(req, ctx);
        this.lastProviderId = provider.id;
        return result;
      },
    });
  }
}

/**
 * Reads back which provider actually produced the last successful call,
 * for whichever concrete `LLMProvider` a caller was handed -- a bare
 * `OpenAILLMProvider`/`GeminiLLMProvider`/`MockLLMProvider`'s own `.id` is
 * already a fixed, accurate label (it never changes calls to calls), while
 * a `FallbackLLMProvider`'s `.id` is only a static "a|b" join of every
 * provider it could use; its `lastProviderId` is the real per-call answer.
 * Used by `storyPlan.ts`/`sceneScript.ts` right after `llm.json()` returns,
 * to label the Job/Asset with the real model that wrote it.
 */
export function resolveUsedLLMProviderId(llm: LLMProvider): string | null {
  if (llm instanceof FallbackLLMProvider) return llm.lastProviderId;
  return llm.id;
}
