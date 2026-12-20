import OpenAI, { toFile } from "openai";
import type { ImageProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

/**
 * Current low-cost default for StoryReel's illustrated scenes. OpenAI's
 * gpt-image-1-mini was retired on 2026-12-01; gpt-image-2.5-flare is the
 * current fast-generation model and supports text + reference-image edits.
 * Model, quality and size remain configurable through the environment.
 */
export const DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-2.5-flare";
export const DEFAULT_OPENAI_IMAGE_QUALITY = "low";
type OpenAIImageQuality = "low" | "medium" | "high" | "auto";

// OpenAI Images API standard rates documented 2026-12-07 for GPT-Image-2.5:
// text input $5/M, image input $8/M, image output $30/M.
const TEXT_INPUT_USD_PER_MILLION = 5;
const IMAGE_INPUT_USD_PER_MILLION = 8;
const IMAGE_OUTPUT_USD_PER_MILLION = 30;

export interface OpenAIImageResponse {
  data?: Array<{ b64_json?: string }>;
  usage?: {
    input_tokens_details?: { image_tokens?: number; text_tokens?: number };
    output_tokens?: number;
  };
}

/** Narrow SDK surface, injectable by callers that need a network-free seam. */
export interface OpenAIImageClient {
  images: {
    generate(
      req: Parameters<OpenAI["images"]["generate"]>[0],
      options?: Parameters<OpenAI["images"]["generate"]>[1],
    ): Promise<OpenAIImageResponse>;
    edit(
      req: Parameters<OpenAI["images"]["edit"]>[0],
      options?: Parameters<OpenAI["images"]["edit"]>[1],
    ): Promise<OpenAIImageResponse>;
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
  if (code === "content_policy_violation") {
    return new ProviderError("SAFETY_BLOCKED", "OpenAI blocked the image request under its safety rules");
  }
  if (status === 429) {
    if (code.includes("insufficient_quota") || type.includes("insufficient_quota") || /quota|credit balance|billing hard limit/i.test(providerMessage)) {
      return new ProviderError(
        "QUOTA_EXHAUSTED",
        `OpenAI image-generation quota is exhausted${providerMessage ? `: ${providerMessage}` : ". Check this account's image usage and billing limit."}`,
      );
    }
    return new ProviderError(
      "RATE_LIMITED",
      `OpenAI image request limit reached${providerMessage ? `: ${providerMessage}` : ". The image API asked us to slow down."}`,
      retryAfterSec,
    );
  }
  if (status === 401 || status === 403) {
    return new ProviderError("AUTH_INVALID", `OpenAI image credential was rejected${providerMessage ? `: ${providerMessage}` : ". Check the saved API key."}`);
  }
  if (status === 400) return new ProviderError("BAD_INPUT", `OpenAI rejected the image request${providerMessage ? `: ${providerMessage}` : "."}`);
  if (typeof status === "number" && status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `OpenAI image provider returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "OpenAI image request failed");
}

function outputSize(aspectRatio: "16:9" | "9:16" | "1:1"): "1536x1024" | "1024x1536" | "1024x1024" {
  if (aspectRatio === "16:9") return "1536x1024";
  if (aspectRatio === "9:16") return "1024x1536";
  return "1024x1024";
}

function extensionForMime(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  return "png";
}

function imageCostUsd(usage: OpenAIImageResponse["usage"]): number | undefined {
  if (!usage?.input_tokens_details || usage.output_tokens === undefined) return undefined;
  const { image_tokens = 0, text_tokens = 0 } = usage.input_tokens_details;
  return (
    (text_tokens * TEXT_INPUT_USD_PER_MILLION +
      image_tokens * IMAGE_INPUT_USD_PER_MILLION +
      usage.output_tokens * IMAGE_OUTPUT_USD_PER_MILLION) /
    1_000_000
  );
}

/** OpenAI Images API adapter for character sheets and scene stills. */
export class OpenAIImageProvider implements ImageProvider {
  id = "openai-image";
  private model: string;
  private quality: OpenAIImageQuality;
  private client: OpenAIImageClient;

  constructor(opts: { apiKey: string; model?: string; quality?: string; client?: OpenAIImageClient }) {
    this.model = opts.model ?? process.env.OPENAI_IMAGE_MODEL ?? DEFAULT_OPENAI_IMAGE_MODEL;
    const quality = opts.quality ?? process.env.OPENAI_IMAGE_QUALITY ?? DEFAULT_OPENAI_IMAGE_QUALITY;
    if (!["low", "medium", "high", "auto"].includes(quality)) {
      throw new Error("OPENAI_IMAGE_QUALITY must be one of low, medium, high, or auto");
    }
    this.quality = quality as OpenAIImageQuality;
    this.client = opts.client ?? (new OpenAI({ apiKey: opts.apiKey }) as OpenAIImageClient);
  }

  async generate(
    req: Parameters<ImageProvider["generate"]>[0],
    ctx: ProviderContext,
  ): ReturnType<ImageProvider["generate"]> {
    if (req.refs.length > 16) {
      throw new ProviderError("BAD_INPUT", "OpenAI image edits support at most 16 reference images");
    }

    const labeledRefs = req.refs
      .filter((ref) => ref.label.trim().length > 0)
      .map((ref) =>
        ref.kind === "object"
          ? `Reference image for ${ref.label}: preserve this object's exact appearance.`
          : `Reference image for ${ref.label}: preserve this character's appearance.`,
      );
    const prompt = [...labeledRefs, req.prompt].join("\n\n");
    const params = {
      model: this.model,
      prompt,
      size: outputSize(req.aspectRatio),
      quality: this.quality,
      output_format: "png" as const,
    };

    let response: OpenAIImageResponse;
    try {
      if (req.refs.length === 0) {
        response = await this.client.images.generate(params, { signal: ctx.signal });
      } else {
        const images = await Promise.all(
          req.refs.map((ref, index) =>
            toFile(ref.data, `reference-${index + 1}.${extensionForMime(ref.mime)}`, { type: ref.mime }),
          ),
        );
        response = await this.client.images.edit({ ...params, image: images }, { signal: ctx.signal });
      }
    } catch (err) {
      if (ctx.signal.aborted) throw new ProviderError("CANCELLED", "OpenAI image request was cancelled");
      throw classifySdkError(err);
    }

    const encoded = response.data?.[0]?.b64_json;
    if (!encoded) throw new ProviderError("OUTPUT_INVALID", "OpenAI image response contained no image data");

    return {
      image: Buffer.from(encoded, "base64"),
      mime: "image/png",
      meta: { model: this.model, quality: this.quality, size: params.size },
      costUsd: imageCostUsd(response.usage),
    };
  }
}
