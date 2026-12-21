import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ProviderContext } from "../types";
import type { GeminiLLMClient } from "./GeminiLLMProvider";
import { GeminiLLMProvider, classifyError, toGeminiSchema } from "./GeminiLLMProvider";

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

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "voice_hint"],
  properties: {
    title: { type: "string" },
    voice_hint: { type: ["string", "null"] },
  },
};
const zodSchema = z.object({ title: z.string(), voice_hint: z.string().nullable() });

function fakeClient(generateContent: GeminiLLMClient["generateContent"]): GeminiLLMClient {
  return { generateContent };
}

describe("GeminiLLMProvider", () => {
  it("has id 'gemini'", () => {
    expect(new GeminiLLMProvider({ apiKey: "k" }).id).toBe("gemini");
  });

  it("parses the model's JSON text against the caller's zod schema", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "k",
      client: fakeClient(async () => ({ text: JSON.stringify({ title: "hi", voice_hint: null }) })),
    });
    const result = await provider.json(
      { system: "s", input: [{ type: "input_text", text: "u" }], schemaName: "t", schema, zod: zodSchema },
      ctx,
    );
    expect(result).toEqual({ title: "hi", voice_hint: null });
  });

  it("throws OUTPUT_INVALID when the model's JSON fails the zod schema", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "k",
      client: fakeClient(async () => ({ text: JSON.stringify({ title: 5, voice_hint: null }) })),
    });
    await expect(
      provider.json({ system: "s", input: [], schemaName: "t", schema, zod: zodSchema }, ctx),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("throws OUTPUT_INVALID when the model's text is not valid JSON", async () => {
    const provider = new GeminiLLMProvider({ apiKey: "k", client: fakeClient(async () => ({ text: "not json" })) });
    await expect(
      provider.json({ system: "s", input: [], schemaName: "t", schema, zod: zodSchema }, ctx),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("propagates a client-thrown error unchanged (the real fetch path classifies before throwing)", async () => {
    const provider = new GeminiLLMProvider({
      apiKey: "k",
      client: fakeClient(async () => {
        throw new Error("boom");
      }),
    });
    await expect(
      provider.json({ system: "s", input: [], schemaName: "t", schema, zod: zodSchema }, ctx),
    ).rejects.toThrow("boom");
  });
});

describe("toGeminiSchema", () => {
  it("uppercases JSON Schema type keywords and drops additionalProperties", () => {
    expect(toGeminiSchema({ type: "object", additionalProperties: false, properties: { a: { type: "string" } } })).toEqual({
      type: "OBJECT",
      properties: { a: { type: "STRING" } },
    });
  });

  it("converts a nullable type array (JSON-Schema convention) to Gemini's type+nullable shape", () => {
    expect(toGeminiSchema({ type: ["string", "null"] })).toEqual({ type: "STRING", nullable: true });
  });

  it("recurses into nested array items and object properties", () => {
    expect(
      toGeminiSchema({
        type: "array",
        items: { type: "object", additionalProperties: false, properties: { voice_hint: { type: ["string", "null"] } } },
      }),
    ).toEqual({
      type: "ARRAY",
      items: { type: "OBJECT", properties: { voice_hint: { type: "STRING", nullable: true } } },
    });
  });
});

describe("classifyError", () => {
  it("maps HTTP 429 with a quota message to QUOTA_EXHAUSTED", () => {
    const err = classifyError(429, { error: { message: "Quota exceeded for metric: x", status: "RESOURCE_EXHAUSTED" } });
    expect(err.code).toBe("QUOTA_EXHAUSTED");
  });

  it("maps HTTP 429 without a quota message to RATE_LIMITED", () => {
    const err = classifyError(429, { error: { message: "slow down", status: "RESOURCE_EXHAUSTED" } });
    expect(err.code).toBe("RATE_LIMITED");
  });

  it("maps HTTP 401/403 to AUTH_INVALID", () => {
    expect(classifyError(401, {}).code).toBe("AUTH_INVALID");
    expect(classifyError(403, {}).code).toBe("AUTH_INVALID");
  });

  it("maps HTTP 400 (our own malformed request) to the terminal BAD_INPUT code, not a fallback-eligible one", () => {
    const err = classifyError(400, { error: { message: "Invalid value", status: "INVALID_ARGUMENT" } });
    expect(err.code).toBe("BAD_INPUT");
  });

  it("maps HTTP 503 to PROVIDER_UNAVAILABLE", () => {
    expect(classifyError(503, { error: { status: "UNAVAILABLE" } }).code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("falls back to PROVIDER_UNAVAILABLE for an unrecognised status", () => {
    expect(classifyError(undefined, {}).code).toBe("PROVIDER_UNAVAILABLE");
  });
});
