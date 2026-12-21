import { Client } from "@gradio/client";
import type { ProviderContext, VideoProvider } from "../types";
import { ProviderError } from "../ProviderError";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER } from "../../media/sizes";

const GENERATE_ENDPOINT = "/generate_video";
export const DEFAULT_HF_SPACE_ID = "zerogpu-aoti/wan2-2-fp8da-aoti-faster";
/** Leave headroom for the model call: a remaining allowance below one minute
 * repeatedly caused 5-second clips to be rejected as quota exceeded. */
export const HF_VIDEO_QUOTA_MINIMUM_SECONDS = 60;

// ARCHITECTURE.md §8.4's reference parameter list for
// zerogpu-aoti/wan2-2-fp8da-aoti-faster, transcribed verbatim and in the
// SDK's own documented order -- `checkContract` compares `view_api()`'s
// live parameter list against this exact array.
export const HF_SPACE_EXPECTED_PARAMETERS = [
  "input_image",
  "prompt",
  "steps",
  "negative_prompt",
  "duration_seconds",
  "guidance_scale",
  "guidance_scale_2",
  "seed",
  "randomize_seed",
] as const;

/**
 * The outcome this adapter needs from `@gradio/client`'s `predict()`/
 * `view_api()` calls, already decoded into app-level shape -- same seam
 * style as `FalClient`/`ReplicateClient`: the injected interface hides the
 * raw `PredictReturn`/`FileData` envelope (see
 * `node_modules/@gradio/client/dist/types.d.ts`) so
 * HfSpaceVideoProvider.test.ts can prove request shape, `checkContract`
 * behaviour and error classification against a hand-built fake, never a
 * real network call or Space connection.
 */
export interface HfSpaceVideoResult {
  video: Buffer;
  seed?: number;
}

export interface HfSpaceApiInfo {
  named_endpoints: Record<string, { parameters: Array<{ parameter_name: string }> }>;
}

export interface HfZeroGpuQuota {
  base: number;
  current: number;
  resetsAt: string | null;
  runs?: { used: number; limit: number; remaining: number; resetsAt: string | null };
}

export interface HfSpaceClient {
  predict(endpoint: string, data: Record<string, unknown>): Promise<HfSpaceVideoResult>;
  view_api(): Promise<HfSpaceApiInfo>;
  getZeroGpuQuota?(): Promise<HfZeroGpuQuota>;
}

/**
 * Maps a thrown `@gradio/client` error to this project's normalised
 * `ProviderError` codes, per ARCHITECTURE.md §8.2's classification table.
 * Unlike fal/Replicate, the Gradio client surfaces failures as plain
 * `Error`s with a human-readable message (no structured HTTP status) --
 * §8.2's own "Examples" column names the exact substrings ("sleeping",
 * "paused", "runtime error", GPU quota text, "unauthorized") this classifier
 * matches on. Never passes the raw SDK error through -- and never the
 * hfToken used to construct the client.
 */
function classifySdkError(err: unknown): ProviderError {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  if (lower.includes("quota")) {
    return new ProviderError("QUOTA_EXHAUSTED", "HF Space GPU quota was exceeded");
  }
  if (lower.includes("unauthorized") || lower.includes("invalid token") || lower.includes("401") || lower.includes("403")) {
    return new ProviderError("AUTH_INVALID", "HF Space request was rejected (invalid credential)");
  }
  if (lower.includes("sleeping") || lower.includes("paused") || lower.includes("runtime error") || lower.includes("queue")) {
    return new ProviderError("PROVIDER_UNAVAILABLE", "HF Space is unavailable (sleeping, paused or a runtime error)");
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "HF Space video request failed");
}

/**
 * Builds the real `HfSpaceClient`, constructed fresh per call from
 * `hfToken`/`spaceId` only (per §8.4: `Client.connect(spaceId, {
 * hf_token })`). `hfToken` lives only in this closure -- it is never stored
 * on the returned object, logged, or placed in a thrown error.
 */
function realClient(hfToken: string, spaceId: string): HfSpaceClient {
  let connected: Promise<Client> | undefined;
  function connection(): Promise<Client> {
    connected ??= Client.connect(spaceId, { token: hfToken as `hf_${string}` });
    return connected;
  }

  return {
    async predict(endpoint, data) {
      const client = await connection();
      const result = await client.predict(endpoint, data);
      const [video, seed] = result.data as [{ url?: string } | string, number];
      const url = typeof video === "string" ? video : video?.url;
      if (!url) {
        throw new ProviderError("OUTPUT_INVALID", "HF Space video response contained no video URL");
      }
      const res = await fetch(url);
      if (!res.ok) {
        throw new ProviderError("OUTPUT_INVALID", "HF Space video file download failed");
      }
      return { video: Buffer.from(await res.arrayBuffer()), seed };
    },
    async view_api() {
      const client = await connection();
      return client.view_api();
    },
    async getZeroGpuQuota() {
      const response = await fetch("https://huggingface.co/api/spaces/zero-gpu/quota", {
        headers: { Authorization: `Bearer ${hfToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`HF ZeroGPU quota check returned HTTP ${response.status}`);
      const data = await response.json() as {
        base?: unknown;
        current?: unknown;
        resetsAt?: unknown;
        runs?: { used?: unknown; limit?: unknown; remaining?: unknown; resetsAt?: unknown };
      };
      if (typeof data.base !== "number" || typeof data.current !== "number") {
        throw new Error("HF ZeroGPU quota response was missing quota values");
      }
      const runs = data.runs && typeof data.runs.used === "number" && typeof data.runs.limit === "number" && typeof data.runs.remaining === "number"
        ? {
            used: data.runs.used,
            limit: data.runs.limit,
            remaining: data.runs.remaining,
            resetsAt: typeof data.runs.resetsAt === "string" ? data.runs.resetsAt : null,
          }
        : undefined;
      return {
        base: data.base,
        current: data.current,
        resetsAt: typeof data.resetsAt === "string" ? data.resetsAt : null,
        ...(runs ? { runs } : {}),
      };
    },
  };
}

/**
 * Real `VideoProvider` for the HF Space pool (§8.3's third/last-paid rung of
 * the video fallback ladder, before Ken Burns). `generate()` calls the
 * Space's `/generate_video` endpoint with §8.4's reference parameters,
 * reading `[video, seed]` from the response. `checkContract` calls
 * `view_api()` and compares its live parameter list against
 * `HF_SPACE_EXPECTED_PARAMETERS`, throwing `CONTRACT_CHANGED` on a mismatch
 * -- §8.4's own instruction, "on worker boot and every health check".
 * `maxConcurrency` (§8.4: "one in-flight job per HF account") is the
 * credential row's own `maxConcurrency` field (admin-configurable, M1), not
 * hardcoded here -- `videoProviders.ts`'s scheduler wiring enforces it, the
 * same way it enforces every other provider's per-credential capacity.
 * `hfToken` is passed only to the constructor and never stored, logged, or
 * placed in a thrown error.
 */
export class HfSpaceVideoProvider implements VideoProvider {
  id = "hf_space";
  sizes = {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.hfSpace480p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.hfSpace480p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.hfSpace480p,
  };
  private client: HfSpaceClient;

  constructor(opts: { hfToken: string; spaceId: string; client?: HfSpaceClient }) {
    // `opts.client` is the unit-test seam; production always builds the real
    // SDK client here, from `opts.hfToken`/`opts.spaceId` only.
    this.client = opts.client ?? realClient(opts.hfToken, opts.spaceId);
  }

  async checkContract(_ctx: ProviderContext): Promise<void> {
    let info: HfSpaceApiInfo;
    try {
      info = await this.client.view_api();
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw classifySdkError(err);
    }
    const endpoint = info.named_endpoints[GENERATE_ENDPOINT];
    const liveParameters = endpoint?.parameters.map((p) => p.parameter_name) ?? [];
    const expected = [...HF_SPACE_EXPECTED_PARAMETERS];
    const matches = endpoint !== undefined && liveParameters.length === expected.length && liveParameters.every((name, i) => name === expected[i]);
    if (!matches) {
      throw new ProviderError(
        "CONTRACT_CHANGED",
        `HF Space ${GENERATE_ENDPOINT} parameter list changed (expected [${expected.join(", ")}], got [${liveParameters.join(", ")}])`,
      );
    }
  }

  async checkQuota() {
    return this.client.getZeroGpuQuota?.() ?? null;
  }

  async generate(
    req: Parameters<VideoProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<VideoProvider["generate"]> {
    // `VideoProvider.generate`'s `image` became optional (meta-muse-provider
    // plan, task 5) only so Meta Muse's image-less motion path can omit it --
    // this Space's image-to-video endpoint still requires an input image in
    // practice, so a caller that omits it here is a configuration error.
    if (!req.image) {
      throw new ProviderError("BAD_INPUT", "HF Space video request requires an input image");
    }
    let result: HfSpaceVideoResult;
    try {
      result = await this.client.predict(GENERATE_ENDPOINT, {
        input_image: req.image,
        prompt: req.prompt,
        steps: req.steps ?? 4,
        negative_prompt: req.negativePrompt,
        duration_seconds: req.durationSec,
        guidance_scale: 1,
        guidance_scale_2: 1,
        // The Space declares seed as a required numeric input even when
        // randomize_seed is true. Passing undefined works in our mock seam
        // but the live Gradio endpoint rejects the request.
        seed: req.seed ?? 42,
        randomize_seed: true,
      });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw classifySdkError(err);
    }

    if (result.video.length === 0) {
      throw new ProviderError("OUTPUT_INVALID", "HF Space video response contained an empty video file");
    }

    return {
      video: result.video,
      seed: result.seed ?? req.seed,
      meta: {},
    };
  }
}
