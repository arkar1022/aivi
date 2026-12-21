import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { LLMProvider, ProviderContext } from "./types";
import { ProviderError } from "./ProviderError";
import { FallbackLLMProvider } from "./FallbackLLMProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "gemini",
    label: "test",
    enabled: true,
    status: "HEALTHY",
    maxConcurrency: 1,
    inFlight: 0,
    usedToday: 0,
    priority: 100,
    secret: "unused-in-these-tests",
  },
  signal: new AbortController().signal,
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
};

const schema = { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } };
const zodSchema = z.object({ ok: z.boolean() });
const req = { system: "s", input: [], schemaName: "t", schema, zod: zodSchema };

function provider(id: string, json: (...args: Parameters<LLMProvider["json"]>) => Promise<unknown>): LLMProvider {
  return { id, json: json as LLMProvider["json"] };
}

describe("FallbackLLMProvider", () => {
  it("uses the first provider and records its id when it succeeds", async () => {
    const first = provider("gemini", async () => ({ ok: true }));
    const second = provider("openai", async () => ({ ok: true }));
    const fallback = new FallbackLLMProvider([first, second]);
    const result = await fallback.json(req, ctx);
    expect(result).toEqual({ ok: true });
    expect(fallback.lastProviderId).toBe("gemini");
  });

  it("falls back to the next provider on a real provider-availability error, and labels the one that actually succeeded", async () => {
    // QUOTA_EXHAUSTED (an IMMEDIATE_FALLBACK_CODE) rather than
    // PROVIDER_UNAVAILABLE (a BACKOFF_RETRY_CODE): the latter retries the
    // same provider with real exponential backoff before falling back,
    // which this unit test has no reason to wait through.
    const first = provider("gemini", async () => {
      throw new ProviderError("QUOTA_EXHAUSTED", "gemini free tier exhausted");
    });
    const second = provider("openai", async () => ({ ok: true }));
    const fallback = new FallbackLLMProvider([first, second]);
    const result = await fallback.json(req, ctx);
    expect(result).toEqual({ ok: true });
    expect(fallback.lastProviderId).toBe("openai");
  });

  it("does NOT fall back on a terminal/our-own-bug code (BAD_INPUT) -- it surfaces instead of masking the bug on the other provider", async () => {
    const first = provider("gemini", async () => {
      throw new ProviderError("BAD_INPUT", "malformed request");
    });
    const second = provider("openai", vi.fn(async () => ({ ok: true })));
    const fallback = new FallbackLLMProvider([first, second]);
    await expect(fallback.json(req, ctx)).rejects.toMatchObject({ code: "BAD_INPUT" });
    expect(second.json).not.toHaveBeenCalled();
    expect(fallback.lastProviderId).toBeNull();
  });

  it("throws when constructed with no providers", () => {
    expect(() => new FallbackLLMProvider([])).toThrow();
  });
});
