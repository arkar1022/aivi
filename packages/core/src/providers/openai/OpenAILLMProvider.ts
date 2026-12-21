import OpenAI from "openai";
import type { ZodType } from "zod";
import type { LLMProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

// Not the "-mini" tier: story/scene writing is almost entirely in Burmese
// (ARCHITECTURE.md §6.2/§4.1's default `my-MM` language), a lower-resource
// language where the full model reads and writes noticeably more fluently
// than its mini tier. Override via OPENAI_MODEL for a cheaper/faster run.
export const DEFAULT_OPENAI_TEXT_MODEL = "gpt-5.4";

export interface OpenAILLMClient {
  responses: {
    create(
      req: Parameters<OpenAI["responses"]["create"]>[0],
      options?: Parameters<OpenAI["responses"]["create"]>[1],
    ): Promise<{ output_text: string }>;
  };
}

function classifySdkError(err: unknown): ProviderError {
  const sdkError = err as {
    status?: unknown;
    code?: unknown;
    type?: unknown;
    message?: unknown;
    headers?: { get?: (name: string) => string | null };
    error?: { code?: unknown; type?: unknown; message?: unknown };
  } | null;
  const status = sdkError?.status;
  const providerCode = sdkError?.error?.code ?? sdkError?.code;
  const providerType = sdkError?.error?.type ?? sdkError?.type;
  const providerMessage = typeof sdkError?.error?.message === "string"
    ? sdkError.error.message
    : typeof sdkError?.message === "string" ? sdkError.message : "";
  const code = typeof providerCode === "string" ? providerCode.toLowerCase() : "";
  const type = typeof providerType === "string" ? providerType.toLowerCase() : "";
  const retryAfterHeader = sdkError?.headers?.get?.("retry-after");
  const retryAfterNumber = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN;
  const retryAfterDate = retryAfterHeader && !Number.isFinite(retryAfterNumber) ? Date.parse(retryAfterHeader) : Number.NaN;
  const retryAfterSec = Number.isFinite(retryAfterNumber)
    ? Math.max(1, Math.ceil(retryAfterNumber))
    : Number.isFinite(retryAfterDate)
      ? Math.max(1, Math.ceil((retryAfterDate - Date.now()) / 1000))
      : undefined;
  if (status === 429) {
    if (code.includes("insufficient_quota") || type.includes("insufficient_quota") || /quota|credit balance|billing hard limit/i.test(providerMessage)) {
      return new ProviderError(
        "QUOTA_EXHAUSTED",
        `OpenAI text/token quota is exhausted${providerMessage ? `: ${providerMessage}` : ". Check the account's usage and billing limit."}`,
      );
    }
    return new ProviderError(
      "RATE_LIMITED",
      `OpenAI text request limit reached${providerMessage ? `: ${providerMessage}` : ". The API asked us to slow down."}`,
      retryAfterSec,
    );
  }
  if (status === 401 || status === 403) return new ProviderError("AUTH_INVALID", "OpenAI text credential was rejected");
  if (status === 400) {
    return new ProviderError(
      "BAD_INPUT",
      `OpenAI rejected the text request${providerMessage ? `: ${providerMessage}` : ""}`,
    );
  }
  if (typeof status === "number" && status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `OpenAI text provider returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "OpenAI text request failed");
}

/** OpenAI Responses API adapter using strict JSON Schema outputs. */
export class OpenAILLMProvider implements LLMProvider {
  id = "openai";
  private model: string;
  private client: OpenAILLMClient;

  constructor(opts: { apiKey: string; model?: string; client?: OpenAILLMClient }) {
    this.model = opts.model ?? process.env.OPENAI_MODEL ?? DEFAULT_OPENAI_TEXT_MODEL;
    this.client = opts.client ?? (new OpenAI({ apiKey: opts.apiKey }) as OpenAILLMClient);
  }

  async json<T>(
    req: { system: string; input: unknown[]; schemaName: string; schema: object; zod: ZodType<T> },
    ctx: ProviderContext,
  ): Promise<T> {
    let response: { output_text: string };
    try {
      response = await this.client.responses.create(
        {
          model: this.model as Parameters<OpenAI["responses"]["create"]>[0]["model"],
          instructions: req.system,
          input: [
            {
              role: "user",
              content: req.input as Parameters<OpenAI["responses"]["create"]>[0]["input"] & unknown[],
            },
          ] as Parameters<OpenAI["responses"]["create"]>[0]["input"],
          text: {
            format: {
              type: "json_schema",
              name: req.schemaName,
              schema: req.schema as Record<string, unknown>,
              strict: true,
            },
          },
          store: false,
        },
        { signal: ctx.signal },
      );
    } catch (err) {
      if (ctx.signal.aborted) throw new ProviderError("CANCELLED", "OpenAI text request was cancelled");
      throw classifySdkError(err);
    }

    let value: unknown;
    try {
      value = JSON.parse(response.output_text);
    } catch {
      throw new ProviderError("OUTPUT_INVALID", "OpenAI returned text that was not valid JSON");
    }
    const parsed = req.zod.safeParse(value);
    if (!parsed.success) throw new ProviderError("OUTPUT_INVALID", parsed.error.message);
    return parsed.data;
  }
}
