import type { ProviderContext, VideoProvider } from "../types";
import { ProviderError } from "../ProviderError";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER } from "../../media/sizes";

/**
 * The outcome this adapter needs from Meta's Muse Video 2 HTTP call,
 * already decoded into app-level shape -- same seam style as
 * `FalClient`/`ReplicateClient`: the injected interface hides the raw HTTP
 * response (status code, body shape, any download step) so
 * `MuseVideoProvider.test.ts` can prove request shape (both the
 * with-image/animate call and the no-image/direct-from-prompt call) and
 * error classification against a hand-built fake, never a real network
 * call.
 */
export interface MuseVideoResult {
  video: Buffer;
  seed?: number;
}

export interface MuseVideoClient {
  generate(input: Record<string, unknown>): Promise<MuseVideoResult>;
}

// Assuming: Meta's Model API base + video endpoint path (`api.meta.ai/v1`
// is confirmed by the spec's Constraints for the *image* endpoints only --
// video/voice endpoint shapes are explicitly unconfirmed from public docs
// and gated behind a logged-in dev.meta.ai account this builder has no
// access to) · Risk: the real endpoint path or request-field names differ,
// so `realClient` below 404s or 422s against the live API on first real
// use · Verify by: reading the account's own Model API reference for Muse
// Video 2 (dev.meta.ai/docs) before the first real (non-mocked) call, and
// fixing only `realClient`'s path/body here -- the `VideoProvider`
// interface contract and `MuseVideoClient` seam stay as planned.
const DEFAULT_API_BASE = "https://api.meta.ai/v1";
const DEFAULT_MODEL = "muse-video-2.0";
const GENERATE_PATH = "/videos/generations";

/**
 * Maps a non-2xx fetch `Response` to this project's normalised
 * `ProviderError` codes, matching the classification table
 * `FalVideoProvider.ts`/`ReplicateVideoProvider.ts` already use for their
 * own SDKs' error shapes (ARCHITECTURE.md §8.2).
 */
function classifyHttpError(status: number): ProviderError {
  if (status === 429) {
    return new ProviderError("RATE_LIMITED", "Meta Muse video request was rate-limited");
  }
  if (status === 401 || status === 403) {
    return new ProviderError("AUTH_INVALID", "Meta Muse video request was rejected (invalid credential)");
  }
  if (status === 422 || status === 400) {
    return new ProviderError("BAD_INPUT", "Meta Muse video request had invalid parameters");
  }
  if (status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `Meta Muse video provider returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "Meta Muse video request failed");
}

/**
 * Builds the real `MuseVideoClient`, constructed fresh per call from
 * `apiKey`/`apiBase` only. `apiKey` lives only in this closure's `Authorization`
 * header -- it is never stored on the returned object, logged, or placed in
 * a thrown error. The response shape (an OpenAI-Images-API-style
 * `data: [{ url } | { b64_json }]` envelope, matching the confirmed image
 * endpoint's convention -- see the "Assuming" note above for why this is
 * unverified for video specifically) is decoded into a plain `Buffer` so the
 * adapter never reasons about Meta's raw envelope.
 */
function realClient(apiKey: string, apiBase: string): MuseVideoClient {
  return {
    async generate(input) {
      const res = await fetch(`${apiBase}${GENERATE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        throw classifyHttpError(res.status);
      }
      const body = (await res.json()) as { data?: { url?: string; b64_json?: string }[]; seed?: number };
      const entry = body.data?.[0];
      if (!entry) {
        throw new ProviderError("OUTPUT_INVALID", "Meta Muse video response contained no output");
      }
      let video: Buffer;
      if (entry.b64_json) {
        video = Buffer.from(entry.b64_json, "base64");
      } else if (entry.url) {
        const fileRes = await fetch(entry.url);
        if (!fileRes.ok) {
          throw new ProviderError("OUTPUT_INVALID", "Meta Muse video file download failed");
        }
        video = Buffer.from(await fileRes.arrayBuffer());
      } else {
        throw new ProviderError("OUTPUT_INVALID", "Meta Muse video response contained no video URL or data");
      }
      return { video, seed: body.seed };
    },
  };
}

/**
 * Real `VideoProvider` for Meta's Muse Video 2 model (meta-muse-provider
 * plan, task 5). Dispatched directly from `project.motionProvider ===
 * "muse"` (bypassing the fal/replicate/hf_space fallback ladder -- a user
 * choice per the spec's Non-goals, not folded into that ladder).
 *
 * `generate()` supports two call shapes:
 *  - `req.image` present: the normal path, animates that image (same
 *    request shape as `FalVideoProvider`/`ReplicateVideoProvider`).
 *  - `req.image` absent: the Muse-motion path (spec Desired behavior §2),
 *    generating directly from `req.prompt` + `req.refs` (locked
 *    character/object reference images) + `req.durationSec`, with no
 *    intermediate scene-image asset ever produced.
 *
 * `apiKey` is passed only to the constructor and never stored, logged, or
 * placed in a thrown error -- same discipline as `FalVideoProvider`.
 */
export class MuseVideoProvider implements VideoProvider {
  id = "meta_muse";
  sizes = {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.provider720p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.provider720p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.provider720p,
  };
  private model: string;
  private client: MuseVideoClient;

  constructor(opts: { apiKey: string; model?: string; apiBase?: string; client?: MuseVideoClient }) {
    this.model = opts.model ?? process.env.META_MUSE_VIDEO_MODEL ?? DEFAULT_MODEL;
    // `opts.client` is the unit-test seam; production always builds the
    // real HTTP client here, from `opts.apiKey` only -- the key is never
    // stored anywhere else on this instance, logged, or echoed in a thrown
    // error.
    this.client = opts.client ?? realClient(opts.apiKey, opts.apiBase ?? process.env.META_MUSE_API_BASE ?? DEFAULT_API_BASE);
  }

  async generate(
    req: Parameters<VideoProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<VideoProvider["generate"]> {
    if (!req.image && (!req.refs || req.refs.length === 0)) {
      throw new ProviderError("BAD_INPUT", "Meta Muse video request needs either an image or a prompt + refs");
    }

    const input: Record<string, unknown> = {
      model: this.model,
      prompt: req.prompt,
      negative_prompt: req.negativePrompt,
      duration_seconds: req.durationSec,
      steps: req.steps ?? 4,
      seed: req.seed,
    };
    if (req.image) {
      input.image = `data:application/octet-stream;base64,${req.image.toString("base64")}`;
    } else {
      input.reference_images = (req.refs ?? []).map((ref) => ({
        label: ref.label,
        kind: ref.kind,
        data: `data:${ref.mime};base64,${ref.data.toString("base64")}`,
      }));
    }

    let result: MuseVideoResult;
    try {
      result = await this.client.generate(input);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Meta Muse video request failed");
    }

    if (result.video.length === 0) {
      throw new ProviderError("OUTPUT_INVALID", "Meta Muse video response contained an empty video file");
    }

    return {
      video: result.video,
      seed: result.seed ?? req.seed,
      meta: { model: this.model, mode: req.image ? "animate" : "direct" },
    };
  }
}
