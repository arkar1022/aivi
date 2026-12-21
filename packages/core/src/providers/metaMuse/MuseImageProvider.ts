import type { ImageProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

/**
 * The outcome this adapter needs from Meta's Muse Image HTTP call, already
 * decoded into app-level shape -- same seam style as `MuseVideoClient`: the
 * injected interface hides the raw HTTP response (status code, body shape,
 * any download step) so `MuseImageProvider.test.ts` can prove request shape
 * (reference images attached via the `image` argument) and response mapping
 * against a hand-built fake, never a real network call.
 */
export interface MuseImageResult {
  image: Buffer;
  mime?: string;
}

export interface MuseImageClient {
  generate(input: Record<string, unknown>, signal: AbortSignal): Promise<MuseImageResult>;
}

// Verified 2026-12-21 against the live API with the account's real
// credential (meta-muse-provider plan, Follow-up spike -- not the
// originally-assumed shape):
// - the model id is `muse-image-2.0`, not `muse-image`
// - with reference images: `POST /images/edits`, JSON body with
//   `images: [{ image_url: "data:<mime>;base64,..." }, ...]` -- NOT a flat
//   `image: [...]` array of data-URI strings, which the live server
//   rejects with "`image` is only supported for multipart/form-data... for
//   JSON requests, use `images` with items containing `image_url` or
//   `file_id`."
// - with no reference images: `/images/edits` 400s on an empty `images`
//   array ("must be >= 1"); the text-to-image call must go to
//   `POST /images/generations` instead, with no `images` field at all
// - `seed` is not an accepted request parameter on either endpoint
//   (`unknown parameter \`seed\``) -- never send it
// - the response is `{ data: [{ b64_json }], output_format, ... }`; there
//   is no response `seed` field on either endpoint
const DEFAULT_API_BASE = "https://api.meta.ai/v1";
const DEFAULT_MODEL = "muse-image-2.0";
const EDIT_PATH = "/images/edits";
const GENERATE_PATH = "/images/generations";

/**
 * Maps a non-2xx fetch `Response` to this project's normalised
 * `ProviderError` codes, matching the classification table
 * `MuseVideoProvider.ts`/`GeminiImageProvider.ts` already use for their own
 * HTTP/SDK error shapes (ARCHITECTURE.md §8.2).
 */
function classifyHttpError(status: number): ProviderError {
  if (status === 429) {
    return new ProviderError("RATE_LIMITED", "Meta Muse image request was rate-limited");
  }
  if (status === 401 || status === 403) {
    return new ProviderError("AUTH_INVALID", "Meta Muse image request was rejected (invalid credential)");
  }
  if (status === 422 || status === 400) {
    return new ProviderError("BAD_INPUT", "Meta Muse image request had invalid parameters");
  }
  if (status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `Meta Muse image provider returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "Meta Muse image request failed");
}

function outputSize(aspectRatio: "16:9" | "9:16" | "1:1"): "1536x1024" | "1024x1536" | "1024x1024" {
  if (aspectRatio === "16:9") return "1536x1024";
  if (aspectRatio === "9:16") return "1024x1536";
  return "1024x1024";
}

/**
 * Builds the real `MuseImageClient`, constructed fresh per call from
 * `apiKey`/`apiBase` only. `apiKey` lives only in this closure's
 * `Authorization` header -- it is never stored on the returned object,
 * logged, or placed in a thrown error. Dispatches to `/images/edits` when
 * `input.images` is present (reference images supplied) and
 * `/images/generations` otherwise (confirmed live: an empty `images` array
 * on `/images/edits` 400s). The response -- confirmed live, both endpoints
 * -- is `{ data: [{ b64_json }], output_format, ... }`, decoded into a
 * plain `Buffer` + mime so the adapter never reasons about Meta's raw
 * envelope.
 */
function realClient(apiKey: string, apiBase: string): MuseImageClient {
  return {
    async generate(input, signal) {
      const path = Array.isArray(input.images) ? EDIT_PATH : GENERATE_PATH;
      const res = await fetch(`${apiBase}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(input),
        signal,
      });
      if (!res.ok) {
        throw classifyHttpError(res.status);
      }
      const body = (await res.json()) as { data?: { url?: string; b64_json?: string }[]; output_format?: string };
      const entry = body.data?.[0];
      if (!entry) {
        throw new ProviderError("OUTPUT_INVALID", "Meta Muse image response contained no output");
      }
      let image: Buffer;
      if (entry.b64_json) {
        image = Buffer.from(entry.b64_json, "base64");
      } else if (entry.url) {
        const fileRes = await fetch(entry.url, { signal });
        if (!fileRes.ok) {
          throw new ProviderError("OUTPUT_INVALID", "Meta Muse image file download failed");
        }
        image = Buffer.from(await fileRes.arrayBuffer());
      } else {
        throw new ProviderError("OUTPUT_INVALID", "Meta Muse image response contained no image URL or data");
      }
      return { image, mime: body.output_format ? `image/${body.output_format}` : undefined };
    },
  };
}

/**
 * Real `ImageProvider` for Meta's Muse Image model (meta-muse-provider plan,
 * task 3). Dispatched directly from `project.imageProvider === "muse"`
 * (bypassing the cloudflare/openai fallback ladder entirely -- a user
 * choice per the spec's Non-goals, not folded into that ladder).
 *
 * `generate()` calls `POST /images/edits` when `req.refs` is non-empty
 * (each ref encoded as `{ image_url: "data:<mime>;base64,..." }` under
 * `images`) or `POST /images/generations` when there are no refs at all --
 * confirmed live against the real API (see `realClient` above).
 *
 * `apiKey` is passed only to the constructor and never stored, logged, or
 * placed in a thrown error -- same discipline as `MuseVideoProvider`.
 */
export class MuseImageProvider implements ImageProvider {
  id = "meta_muse";
  private model: string;
  private client: MuseImageClient;

  constructor(opts: { apiKey: string; model?: string; apiBase?: string; client?: MuseImageClient }) {
    this.model = opts.model ?? process.env.META_MUSE_IMAGE_MODEL ?? DEFAULT_MODEL;
    // `opts.client` is the unit-test seam; production always builds the
    // real HTTP client here, from `opts.apiKey` only -- the key is never
    // stored anywhere else on this instance, logged, or echoed in a thrown
    // error.
    this.client = opts.client ?? realClient(opts.apiKey, opts.apiBase ?? process.env.META_MUSE_API_BASE ?? DEFAULT_API_BASE);
  }

  async generate(
    req: Parameters<ImageProvider["generate"]>[0],
    ctx: ProviderContext,
  ): ReturnType<ImageProvider["generate"]> {
    const input: Record<string, unknown> = {
      model: this.model,
      prompt: req.prompt,
      size: outputSize(req.aspectRatio),
    };
    // `seed` is not an accepted parameter on either endpoint (confirmed
    // live: "unknown parameter `seed`") -- never sent in the request.
    // An empty `images` array 400s on /images/edits ("must be >= 1"), so
    // the field is omitted entirely when there are no refs, which is what
    // routes `realClient` to /images/generations instead.
    if (req.refs.length > 0) {
      input.images = req.refs.map((ref) => ({
        image_url: `data:${ref.mime};base64,${ref.data.toString("base64")}`,
      }));
    }

    let result: MuseImageResult;
    try {
      result = await this.client.generate(input, ctx.signal);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (ctx.signal.aborted) throw new ProviderError("CANCELLED", "Meta Muse image request was cancelled");
      throw classifyHttpError(500);
    }

    if (result.image.length === 0) {
      throw new ProviderError("OUTPUT_INVALID", "Meta Muse image response contained an empty image file");
    }

    return {
      image: result.image,
      mime: result.mime ?? "image/png",
      meta: { model: this.model, seed: req.seed },
    };
  }
}
