import { createFalClient } from "@fal-ai/client";
import type { ProviderContext, VideoProvider } from "../types";
import { ProviderError } from "../ProviderError";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER } from "../../media/sizes";

/**
 * The outcome this adapter needs from fal's own async job (queue submit +
 * poll/subscribe) pattern, already decoded into app-level shape -- same
 * seam style as `GeminiContentClient`/`AzureSpeechClient`: the injected
 * interface hides the raw SDK response (fal's `Result<T>` envelope, the
 * output file's URL) so FalVideoProvider.test.ts can prove request shape
 * and error classification against a hand-built fake, never a real
 * network call or file download.
 */
export interface FalVideoResult {
  video: Buffer;
  seed?: number;
}

export interface FalClient {
  subscribe(endpointId: string, options: { input: Record<string, unknown> }): Promise<FalVideoResult>;
}

// Assuming: fal's Wan 2.2 i2v endpoint slug (ARCHITECTURE.md §1's tech-stack
// row names "fal" hosting "the same Wan 2.2 i2v model" but not an exact
// endpoint id) -- overridable via `opts.model`/`FAL_VIDEO_MODEL` so a wrong
// guess here is a one-line env fix, not a code change.
const DEFAULT_MODEL = "fal-ai/wan-i2v";

/**
 * Maps a thrown fal `ApiError`-shaped error (`.status`, the SDK's own HTTP
 * status field -- see `node_modules/@fal-ai/client/src/response.d.ts`) to
 * this project's normalised `ProviderError` codes, per ARCHITECTURE.md
 * §8.2's classification table. Never passes the raw SDK error through --
 * and never the apiKey used to construct the client.
 */
function classifySdkError(err: unknown): ProviderError {
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 429) {
    return new ProviderError("RATE_LIMITED", "fal video request was rate-limited");
  }
  if (status === 401 || status === 403) {
    return new ProviderError("AUTH_INVALID", "fal video request was rejected (invalid credential)");
  }
  if (status === 422) {
    return new ProviderError("BAD_INPUT", "fal video request had invalid parameters");
  }
  if (typeof status === "number" && status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `fal video provider returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "fal video request failed");
}

/**
 * Builds the real `FalClient`, constructed fresh per call from `apiKey`
 * only. `apiKey` lives only in this closure -- it is never stored on the
 * returned object, logged, or placed in a thrown error. Wraps fal's
 * `subscribe()` (queue submit + poll until the job completes) and
 * downloads the resulting video file into a `Buffer` so the adapter never
 * has to reason about fal's own `Result<T>` envelope.
 */
function realClient(apiKey: string): FalClient {
  const fal = createFalClient({ credentials: apiKey });
  return {
    async subscribe(endpointId, options) {
      const result = await fal.subscribe(endpointId, { ...options, logs: false });
      const data = result.data as { video?: { url?: string }; seed?: number };
      const url = data.video?.url;
      if (!url) {
        throw new ProviderError("OUTPUT_INVALID", "fal video response contained no video URL");
      }
      const res = await fetch(url);
      if (!res.ok) {
        throw new ProviderError("OUTPUT_INVALID", "fal video file download failed");
      }
      const video = Buffer.from(await res.arrayBuffer());
      return { video, seed: data.seed };
    },
  };
}

/**
 * Real `VideoProvider` for fal (D4/§8.3's first rung of the video fallback
 * ladder, `VIDEO_PROVIDER_ORDER=fal,replicate,hf_space`). `generate()` calls
 * fal's image-to-video endpoint with the Wan 2.2 i2v params, classifies SDK
 * errors per §8.2. `apiKey` is passed only to the constructor and never
 * stored, logged, or placed in a thrown error -- same discipline as
 * `GeminiImageProvider`/`AzureTTSProvider`.
 */
export class FalVideoProvider implements VideoProvider {
  id = "fal";
  sizes = {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.provider720p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.provider720p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.provider720p,
  };
  private model: string;
  private client: FalClient;

  constructor(opts: { apiKey: string; model?: string; client?: FalClient }) {
    this.model = opts.model ?? process.env.FAL_VIDEO_MODEL ?? DEFAULT_MODEL;
    // `opts.client` is the unit-test seam; production always builds the real
    // SDK client here, from `opts.apiKey` only -- the key is never stored
    // anywhere else on this instance, logged, or echoed in a thrown error.
    this.client = opts.client ?? realClient(opts.apiKey);
  }

  async generate(
    req: Parameters<VideoProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<VideoProvider["generate"]> {
    // `VideoProvider.generate`'s `image` became optional (meta-muse-provider
    // plan, task 5) only so Meta Muse's image-less motion path can omit it --
    // fal's Wan 2.2 i2v model still requires an input image in practice, so
    // a caller that omits it here is a configuration error.
    if (!req.image) {
      throw new ProviderError("BAD_INPUT", "fal video request requires an input image");
    }
    let result: FalVideoResult;
    try {
      result = await this.client.subscribe(this.model, {
        input: {
          image_url: `data:application/octet-stream;base64,${req.image.toString("base64")}`,
          prompt: req.prompt,
          negative_prompt: req.negativePrompt,
          duration: req.durationSec,
          steps: req.steps ?? 4,
          seed: req.seed,
        },
      });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw classifySdkError(err);
    }

    if (result.video.length === 0) {
      throw new ProviderError("OUTPUT_INVALID", "fal video response contained an empty video file");
    }

    return {
      video: result.video,
      seed: result.seed ?? req.seed,
      meta: { model: this.model },
    };
  }
}
