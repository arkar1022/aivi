import type { ProviderContext, VideoProvider } from "../types";
import { ProviderError } from "../ProviderError";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER } from "../../media/sizes";

/**
 * The outcome this adapter needs from Meta's Muse Video 2 HTTP call,
 * already decoded into app-level shape -- same seam style as
 * `FalClient`/`ReplicateClient`: the injected interface hides the raw HTTP
 * job-create/poll/download sequence so `MuseVideoProvider.test.ts` can prove
 * request shape (both the with-image/animate call and the no-image/direct-
 * from-prompt call) and error classification against a hand-built fake,
 * never a real network call.
 */
export interface MuseVideoResult {
  video: Buffer;
}

export interface MuseVideoClient {
  generate(input: Record<string, unknown>, signal: AbortSignal): Promise<MuseVideoResult>;
}

// Verified 2026-12-21 against the live API with the account's real
// credential (meta-muse-provider plan, Follow-up spike -- not the
// originally-assumed shape, which was a synchronous call matching the
// image endpoint's envelope):
// - the real endpoint is `POST /videos` (not `/videos/generations`, which
//   404s/405s), and it is an **asynchronous job**: the response is
//   `{ id, status: "queued", ... }`, not a finished video
// - the job must be polled at `GET /videos/{id}` until `status` is
//   `"completed"` (or `"failed"`), then the bytes fetched separately from
//   `GET /videos/{id}/content` (raw `video/mp4` body, not a JSON envelope)
// - accepted request fields are only `model`, `prompt`, `duration`,
//   `ratio` (one of `"16:9" | "9:16" | "1:1"`), and `reference_images:
//   [{ image_url: "data:<mime>;base64,..." }, ...]` -- confirmed live, in
//   that exact shape; `size`, `image`, `images`, `steps`, `seed`, and
//   `negative_prompt` are all rejected as unknown parameters
// - there is no separate "animate this exact image" field: an existing
//   still is passed the same way as any other reference, as one more entry
//   in `reference_images`
const DEFAULT_API_BASE = "https://api.meta.ai/v1";
const DEFAULT_MODEL = "muse-video-2.0";
const CREATE_PATH = "/videos";
const POLL_INTERVAL_MS = 4_000;
const POLL_TIMEOUT_MS = 20 * 60_000;
// A server that accepts the TCP connection but never responds leaves a
// bare `fetch(..., { signal })` hanging forever -- `ctx.signal` only fires
// on an explicit job cancellation, not on a stalled request. Observed live
// 2026-12-23: a video-generation call parked a worker concurrency slot for
// 5+ minutes with zero progress. Each individual request gets its own
// timeout on top of the caller's signal.
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

function withTimeout(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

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

interface MuseVideoJob {
  id: string;
  status: "queued" | "in_progress" | "completed" | "failed" | string;
  error?: { message?: string };
}

/**
 * Builds the real `MuseVideoClient`, constructed fresh per call from
 * `apiKey`/`apiBase` only. `apiKey` lives only in this closure's
 * `Authorization` header -- it is never stored on the returned object,
 * logged, or placed in a thrown error. Creates the job, polls it to a
 * terminal state (aborting the wait, not the already-billed job, if
 * `signal` fires), then downloads the finished video's raw bytes.
 */
function realClient(apiKey: string, apiBase: string): MuseVideoClient {
  const headers = { authorization: `Bearer ${apiKey}` };

  async function createJob(input: Record<string, unknown>, signal: AbortSignal): Promise<MuseVideoJob> {
    const res = await fetch(`${apiBase}${CREATE_PATH}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: withTimeout(signal, REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw classifyHttpError(res.status);
    }
    return (await res.json()) as MuseVideoJob;
  }

  async function pollUntilDone(id: string, signal: AbortSignal): Promise<MuseVideoJob> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (true) {
      const res = await fetch(`${apiBase}${CREATE_PATH}/${id}`, { headers, signal: withTimeout(signal, REQUEST_TIMEOUT_MS) });
      if (!res.ok) {
        throw classifyHttpError(res.status);
      }
      const job = (await res.json()) as MuseVideoJob;
      if (job.status === "completed" || job.status === "failed") {
        return job;
      }
      if (Date.now() > deadline) {
        throw new ProviderError("PROVIDER_UNAVAILABLE", "Meta Muse video job did not finish in time");
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, POLL_INTERVAL_MS);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new ProviderError("CANCELLED", "Meta Muse video request was cancelled"));
        });
      });
    }
  }

  async function downloadContent(id: string, signal: AbortSignal): Promise<Buffer> {
    const res = await fetch(`${apiBase}${CREATE_PATH}/${id}/content`, { headers, signal: withTimeout(signal, DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) {
      throw new ProviderError("OUTPUT_INVALID", "Meta Muse video content download failed");
    }
    return Buffer.from(await res.arrayBuffer());
  }

  return {
    async generate(input, signal) {
      const created = await createJob(input, signal);
      const finished = await pollUntilDone(created.id, signal);
      if (finished.status !== "completed") {
        throw new ProviderError("OUTPUT_INVALID", finished.error?.message ?? "Meta Muse video job failed");
      }
      const video = await downloadContent(created.id, signal);
      return { video };
    },
  };
}

/**
 * Real `VideoProvider` for Meta's Muse Video 2 model (meta-muse-provider
 * plan, task 5). Dispatched directly from `project.motionProvider ===
 * "muse"` (bypassing the fal/replicate/hf_space fallback ladder -- a user
 * choice per the spec's Non-goals, not folded into that ladder).
 *
 * `generate()` supports two call shapes, both built on the one real
 * `reference_images` field the live API actually has:
 *  - `req.image` present: the normal path, animates that still by passing
 *    it as one more `reference_images` entry (Muse has no separate
 *    "animate this image" field) alongside any `req.refs`.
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
    ctx: ProviderContext,
  ): ReturnType<VideoProvider["generate"]> {
    // Verified live 2026-12-21 (meta-muse-provider plan, Follow-up): Muse
    // can generate from a bare prompt with no image and no reference_images
    // at all -- a real call with only `{ model, prompt }` succeeded. The
    // prior guard here rejecting that case was never checked against the
    // live API and blocked exactly this (a no-character scene with nothing
    // to reference); removed.
    const referenceImages: { image_url: string }[] = [];
    if (req.image) {
      referenceImages.push({ image_url: `data:application/octet-stream;base64,${req.image.toString("base64")}` });
    }
    for (const ref of req.refs ?? []) {
      referenceImages.push({ image_url: `data:${ref.mime};base64,${ref.data.toString("base64")}` });
    }

    // `negative_prompt`, `steps`, and `seed` are all rejected as unknown
    // parameters by the live API -- never sent. `ratio` defaults to 16:9
    // only when the caller didn't supply `req.aspectRatio` (every current
    // caller does, via `IMAGE_ASPECT_RATIO_BY_LAYOUT[project.layout]`).
    // `reference_images` is omitted entirely when empty, rather than sent
    // as `[]` -- unverified, and the image endpoint's own empty-array case
    // is a confirmed 400, so the safer verified shape is "absent".
    const input: Record<string, unknown> = {
      model: this.model,
      prompt: req.prompt,
      duration: req.durationSec,
      ratio: req.aspectRatio ?? "16:9",
    };
    if (referenceImages.length > 0) {
      input.reference_images = referenceImages;
    }

    let result: MuseVideoResult;
    try {
      result = await this.client.generate(input, ctx.signal);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (ctx.signal.aborted) throw new ProviderError("CANCELLED", "Meta Muse video request was cancelled");
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Meta Muse video request failed");
    }

    if (result.video.length === 0) {
      throw new ProviderError("OUTPUT_INVALID", "Meta Muse video response contained an empty video file");
    }

    return {
      video: result.video,
      seed: req.seed,
      meta: { model: this.model, mode: req.image ? "animate" : "direct" },
    };
  }
}
