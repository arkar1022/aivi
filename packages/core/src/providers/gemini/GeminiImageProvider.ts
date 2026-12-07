import { GoogleGenAI } from "@google/genai";
import type { ImageProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

/**
 * The slice of `@google/genai`'s `ai.models.generateContent` this adapter
 * depends on, injectable via the constructor's `client` option so
 * GeminiImageProvider.test.ts can prove request shape and error
 * classification against a hand-built fake -- never a real network call.
 */
export interface GeminiContentClient {
  models: {
    generateContent(req: {
      model: string;
      contents: Array<{
        role: "user";
        parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
      }>;
      config: { responseModalities: string[]; imageConfig: { aspectRatio: string } };
    }): Promise<{
      candidates?: Array<{
        finishReason?: string;
        content?: {
          parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
        };
      }>;
    }>;
  };
}

const DEFAULT_MODEL = "gemini-3.1-flash-image";

/**
 * Maps a thrown `@google/genai` SDK error to this project's normalised
 * `ProviderError` codes, per ARCHITECTURE.md §8.2's classification table:
 * 429 -> RATE_LIMITED, 401/403 -> AUTH_INVALID, 5xx -> PROVIDER_UNAVAILABLE,
 * anything else -> PROVIDER_UNAVAILABLE (never passes the raw SDK error --
 * and never the apiKey used to construct the client -- through).
 */
function classifySdkError(err: unknown): ProviderError {
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 429) {
    return new ProviderError("RATE_LIMITED", "Gemini image request was rate-limited");
  }
  if (status === 401 || status === 403) {
    return new ProviderError("AUTH_INVALID", "Gemini image request was rejected (invalid credential)");
  }
  if (typeof status === "number" && status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `Gemini image provider returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "Gemini image request failed");
}

/**
 * Real `ImageProvider` for Gemini image generation (AGENT_PROMPTS.md
 * §7.1-7.3). Builds the `contents` array in the exact part order §7.3's
 * example call uses: for each `req.refs` entry, an optional text part
 * ("Reference for {label}: keep this exact appearance.") followed by its
 * `inlineData` part, then the scene/character prompt text last. With no
 * refs (the bare character-sheet form, §7.1) only the prompt text part is
 * sent. The per-ref "Reference for X" text part is sent only when
 * `ref.label` is a non-empty string -- §7.2 (scene image) needs it for each
 * referenced character, but §7.1 (character reference sheet, own-photo
 * refs) specifies no per-ref label text, so `characterImage.ts` passes
 * `label: ""` for those refs and gets no text part.
 */
export class GeminiImageProvider implements ImageProvider {
  id = "gemini";
  private model: string;
  private client: GeminiContentClient;

  constructor(opts: { apiKey: string; model?: string; client?: GeminiContentClient }) {
    this.model = opts.model ?? process.env.GEMINI_IMAGE_MODEL ?? DEFAULT_MODEL;
    // `opts.client` is the unit-test seam; production always builds the real
    // SDK client here, from `opts.apiKey` only -- the key is never stored
    // anywhere else on this instance, logged, or echoed in a thrown error.
    this.client = opts.client ?? (new GoogleGenAI({ apiKey: opts.apiKey }) as unknown as GeminiContentClient);
  }

  async generate(
    req: Parameters<ImageProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<ImageProvider["generate"]> {
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    for (const ref of req.refs) {
      if (ref.label !== "") {
        parts.push({ text: `Reference for ${ref.label}: keep this exact appearance.` });
      }
      parts.push({ inlineData: { mimeType: ref.mime, data: ref.data.toString("base64") } });
    }
    parts.push({ text: req.prompt });

    let res: Awaited<ReturnType<GeminiContentClient["models"]["generateContent"]>>;
    try {
      res = await this.client.models.generateContent({
        model: this.model,
        contents: [{ role: "user", parts }],
        config: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: req.aspectRatio } },
      });
    } catch (err) {
      throw classifySdkError(err);
    }

    const candidate = res.candidates?.[0];
    const imagePart = candidate?.content?.parts?.find((p) => p.inlineData);
    if (!imagePart?.inlineData?.data) {
      // §7.3's own comment: "finishReason SAFETY -> SAFETY_BLOCKED; else OUTPUT_INVALID".
      if (candidate?.finishReason === "SAFETY") {
        throw new ProviderError("SAFETY_BLOCKED", "Gemini image request was blocked by the safety filter");
      }
      throw new ProviderError("OUTPUT_INVALID", "Gemini image response contained no image data");
    }

    return {
      image: Buffer.from(imagePart.inlineData.data, "base64"),
      mime: imagePart.inlineData.mimeType ?? "image/png",
      meta: { model: this.model, finishReason: candidate?.finishReason },
    };
  }
}
