import type { ZodType } from "zod";
import type { LLMProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

export const DEFAULT_GEMINI_TEXT_MODEL = "gemini-3.5-flash-lite";

export interface GeminiLLMClient {
  generateContent(req: {
    model: string;
    system: string;
    input: unknown[];
    schemaName: string;
    schema: object;
    signal: AbortSignal;
  }): Promise<{ text: string }>;
}

/**
 * Maps a thrown fetch/SDK error to this project's normalised `ProviderError`
 * codes, mirroring `OpenAILLMProvider.ts`'s `classifySdkError` so both
 * providers behave identically to `runWithProviders`'s fallback ladder (a
 * real Gemini outage falls back to OpenAI the same way a real OpenAI outage
 * would fall back the other way; a bug in OUR request shape surfaces as
 * BAD_INPUT -- a terminal code, never silently retried on the other
 * provider).
 */
/** Exported for direct unit testing: this provider's HTTP classification
 * lives inside its own fetch call (unlike the SDK-based providers, whose
 * error classifiers run on a thrown SDK error object), so there is no
 * injectable-client seam that reaches it -- test it directly instead. */
export function classifyError(status: number | undefined, body: unknown): ProviderError {
  const errorObj = (body as { error?: { message?: unknown; status?: unknown } } | null)?.error;
  const message = typeof errorObj?.message === "string" ? errorObj.message : "";
  const googleStatus = typeof errorObj?.status === "string" ? errorObj.status : "";

  if (status === 429 || googleStatus === "RESOURCE_EXHAUSTED") {
    if (/quota/i.test(message)) {
      return new ProviderError(
        "QUOTA_EXHAUSTED",
        `Gemini text quota is exhausted${message ? `: ${message}` : ""}`,
      );
    }
    return new ProviderError("RATE_LIMITED", `Gemini text request limit reached${message ? `: ${message}` : ""}`);
  }
  if (status === 401 || status === 403 || googleStatus === "PERMISSION_DENIED") {
    return new ProviderError("AUTH_INVALID", "Gemini text credential was rejected");
  }
  if (status === 400 || googleStatus === "INVALID_ARGUMENT") {
    return new ProviderError("BAD_INPUT", `Gemini rejected the text request${message ? `: ${message}` : ""}`);
  }
  if (status === 404 || googleStatus === "NOT_FOUND") {
    // A retired/renamed model -- not fallback-eligible against OpenAI, since
    // the real fix is pointing at a model Gemini still serves, not routing
    // around it.
    return new ProviderError("BAD_INPUT", `Gemini model not found${message ? `: ${message}` : ""}`);
  }
  if (status === 503 || googleStatus === "UNAVAILABLE" || (typeof status === "number" && status >= 500)) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `Gemini text provider is unavailable${message ? `: ${message}` : ""}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", `Gemini text request failed${message ? `: ${message}` : ""}`);
}

/**
 * Converts this project's JSON-Schema-shaped `req.schema` (OpenAI
 * `json_schema` strict-mode convention: lowercase `type`, `additionalProperties:
 * false` at every level) into Gemini's `responseSchema` convention
 * (uppercase `type` enum, no `additionalProperties` key -- Gemini rejects
 * unknown schema keys outright). Recursive since nested `properties`/`items`
 * need the same conversion.
 */
/** Exported for direct unit testing (see `classifyError`'s own note). */
export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const obj = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === "additionalProperties") continue;
    if (key === "type" && typeof value === "string") {
      out[key] = value.toUpperCase();
      continue;
    }
    // JSON Schema's nullable convention (`type: ["string", "null"]`, used by
    // this project's `voice_hint`-style optional fields) isn't valid Gemini
    // schema shape -- Gemini wants a single `type` plus a sibling
    // `nullable: true`.
    if (key === "type" && Array.isArray(value) && value.every((v) => typeof v === "string")) {
      const nonNull = value.find((v) => v !== "null");
      out.type = typeof nonNull === "string" ? nonNull.toUpperCase() : "STRING";
      if (value.includes("null")) out.nullable = true;
      continue;
    }
    out[key] = toGeminiSchema(value);
  }
  return out;
}

/**
 * Every call site builds `req.input` as an array of OpenAI Responses-API
 * "content" blocks (`{ type: "input_text", text: "..." }`) -- see
 * `OpenAILLMProvider.ts`'s own doc comment on that convention. Gemini's
 * `parts` array instead wants a bare `{ text: "..." }` per part, so this
 * extracts just the text, dropping the `type` discriminator Gemini doesn't
 * recognise (an unknown field there wouldn't break the call, but this keeps
 * the wire format exactly what Gemini's own docs show).
 */
function toGeminiParts(input: unknown[]): Array<{ text: string }> {
  return input
    .map((item) => (item as { text?: unknown })?.text)
    .filter((text): text is string => typeof text === "string")
    .map((text) => ({ text }));
}

function realClient(apiKey: string): GeminiLLMClient {
  return {
    async generateContent(req) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${req.model}:generateContent?key=${apiKey}`;
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: req.signal,
          body: JSON.stringify({
            systemInstruction: { role: "user", parts: [{ text: req.system }] },
            contents: [{ role: "user", parts: toGeminiParts(req.input) }],
            generationConfig: {
              responseMimeType: "application/json",
              responseSchema: toGeminiSchema(req.schema),
            },
          }),
        });
      } catch (err) {
        if (req.signal.aborted) throw new ProviderError("CANCELLED", "Gemini text request was cancelled");
        throw new ProviderError("PROVIDER_UNAVAILABLE", `Gemini text request failed to send: ${err instanceof Error ? err.message : String(err)}`);
      }

      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new ProviderError("PROVIDER_UNAVAILABLE", "Gemini returned a response that was not JSON");
      }

      if (!res.ok) {
        throw classifyError(res.status, body);
      }

      const candidate = (body as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
      })?.candidates?.[0];
      if (candidate?.finishReason === "SAFETY" || candidate?.finishReason === "PROHIBITED_CONTENT") {
        throw new ProviderError("SAFETY_BLOCKED", "Gemini blocked the text request (safety filter)");
      }
      const text = candidate?.content?.parts?.find((p) => typeof p.text === "string")?.text;
      if (typeof text !== "string") {
        throw new ProviderError("OUTPUT_INVALID", "Gemini response contained no text output");
      }
      return { text };
    },
  };
}

/**
 * Real `LLMProvider` for the Gemini API (free tier). Structurally identical
 * contract to `OpenAILLMProvider`: same `json<T>(req, ctx)` shape, same
 * `ProviderError` codes, so both can sit in the same `runWithProviders`
 * fallback ladder (`FallbackLLMProvider`) interchangeably. Chosen as the
 * project's preferred text provider for Burmese narration -- Google's own
 * Gemini models rank highest on the BURMESE-SAN 2026 benchmark among models
 * that benchmark tested.
 */
export class GeminiLLMProvider implements LLMProvider {
  id = "gemini";
  private model: string;
  private client: GeminiLLMClient;

  constructor(opts: { apiKey: string; model?: string; client?: GeminiLLMClient }) {
    this.model = opts.model ?? process.env.GEMINI_TEXT_MODEL ?? DEFAULT_GEMINI_TEXT_MODEL;
    this.client = opts.client ?? realClient(opts.apiKey);
  }

  async json<T>(
    req: { system: string; input: unknown[]; schemaName: string; schema: object; zod: ZodType<T> },
    ctx: ProviderContext,
  ): Promise<T> {
    const response = await this.client.generateContent({
      model: this.model,
      system: req.system,
      input: req.input,
      schemaName: req.schemaName,
      schema: req.schema,
      signal: ctx.signal,
    });

    let value: unknown;
    try {
      value = JSON.parse(response.text);
    } catch {
      throw new ProviderError("OUTPUT_INVALID", "Gemini returned text that was not valid JSON");
    }
    const parsed = req.zod.safeParse(value);
    if (!parsed.success) throw new ProviderError("OUTPUT_INVALID", parsed.error.message);
    return parsed.data;
  }
}
