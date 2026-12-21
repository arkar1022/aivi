import Replicate from "replicate";
import type { ProviderContext, VideoProvider } from "../types";
import { ProviderError } from "../ProviderError";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER } from "../../media/sizes";

/**
 * The outcome this adapter needs from the `replicate` SDK's `run()` call,
 * already decoded into app-level shape -- same seam style as
 * `FalClient`/`GeminiContentClient`: the injected interface hides
 * Replicate's own output shape (a `FileOutput`/URL the SDK returns) so
 * ReplicateVideoProvider.test.ts can prove request shape and error
 * classification against a hand-built fake, never a real network call or
 * file download.
 */
export interface ReplicateVideoResult {
  video: Buffer;
  seed?: number;
}

export interface ReplicateClient {
  run(identifier: string, options: { input: Record<string, unknown> }): Promise<ReplicateVideoResult>;
}

// Assuming: Replicate's Wan 2.2 i2v model version (ARCHITECTURE.md §1's
// tech-stack row names "Replicate SDK" hosting "the same Wan 2.2 i2v model"
// but not an exact `owner/model:version` identifier) -- overridable via
// `opts.model`/`REPLICATE_VIDEO_MODEL` so a wrong guess here is a one-line
// env fix, not a code change.
const DEFAULT_MODEL = "wavespeedai/wan-2.2-i2v-fast";

/**
 * Maps a thrown Replicate SDK error to this project's normalised
 * `ProviderError` codes, per ARCHITECTURE.md §8.2's classification table.
 * The SDK's own `ApiError` carries the raw HTTP `Response` on `.response`
 * (see `node_modules/replicate/index.d.ts`) -- read only its `.status`,
 * never its body. Never passes the raw SDK error through -- and never the
 * apiKey used to construct the client.
 */
function classifySdkError(err: unknown): ProviderError {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  if (status === 429) {
    return new ProviderError("RATE_LIMITED", "Replicate video request was rate-limited");
  }
  if (status === 401 || status === 403) {
    return new ProviderError("AUTH_INVALID", "Replicate video request was rejected (invalid credential)");
  }
  if (status === 422) {
    return new ProviderError("BAD_INPUT", "Replicate video request had invalid parameters");
  }
  if (typeof status === "number" && status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `Replicate video provider returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "Replicate video request failed");
}

async function toBuffer(output: unknown): Promise<Buffer> {
  const item = Array.isArray(output) ? output[0] : output;
  if (item && typeof (item as { blob?: unknown }).blob === "function") {
    const blob = await (item as { blob(): Promise<Blob> }).blob();
    return Buffer.from(await blob.arrayBuffer());
  }
  if (typeof item === "string") {
    const res = await fetch(item);
    if (!res.ok) throw new ProviderError("OUTPUT_INVALID", "Replicate video file download failed");
    return Buffer.from(await res.arrayBuffer());
  }
  throw new ProviderError("OUTPUT_INVALID", "Replicate video response contained no recognisable video output");
}

/**
 * Builds the real `ReplicateClient`, constructed fresh per call from
 * `apiKey` only. `apiKey` lives only in this closure -- it is never stored
 * on the returned object, logged, or placed in a thrown error.
 */
function realClient(apiKey: string): ReplicateClient {
  const replicate = new Replicate({ auth: apiKey });
  return {
    async run(identifier, options) {
      const output = await replicate.run(identifier as `${string}/${string}`, { input: options.input });
      const video = await toBuffer(output);
      const seed = (options.input as { seed?: number }).seed;
      return { video, seed };
    },
  };
}

/**
 * Real `VideoProvider` for Replicate (§8.3's second rung of the video
 * fallback ladder, after fal). `generate()` uses the `replicate` SDK's
 * `run()` against a Wan 2.2 i2v model version, same params as
 * `FalVideoProvider`, same error-classification discipline. `apiKey` is
 * passed only to the constructor and never stored, logged, or placed in a
 * thrown error.
 */
export class ReplicateVideoProvider implements VideoProvider {
  id = "replicate";
  sizes = {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.provider720p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.provider720p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.provider720p,
  };
  private model: string;
  private client: ReplicateClient;

  constructor(opts: { apiKey: string; model?: string; client?: ReplicateClient }) {
    this.model = opts.model ?? process.env.REPLICATE_VIDEO_MODEL ?? DEFAULT_MODEL;
    // `opts.client` is the unit-test seam; production always builds the real
    // SDK client here, from `opts.apiKey` only.
    this.client = opts.client ?? realClient(opts.apiKey);
  }

  async generate(
    req: Parameters<VideoProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<VideoProvider["generate"]> {
    // `VideoProvider.generate`'s `image` became optional (meta-muse-provider
    // plan, task 5) only so Meta Muse's image-less motion path can omit it --
    // Replicate's Wan 2.2 i2v model still requires an input image in
    // practice, so a caller that omits it here is a configuration error,
    // not a request shape this adapter understands.
    if (!req.image) {
      throw new ProviderError("BAD_INPUT", "replicate video request requires an input image");
    }
    let result: ReplicateVideoResult;
    try {
      result = await this.client.run(this.model, {
        input: {
          image: `data:application/octet-stream;base64,${req.image.toString("base64")}`,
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
      throw new ProviderError("OUTPUT_INVALID", "Replicate video response contained an empty video file");
    }

    return {
      video: result.video,
      seed: result.seed ?? req.seed,
      meta: { model: this.model },
    };
  }
}
