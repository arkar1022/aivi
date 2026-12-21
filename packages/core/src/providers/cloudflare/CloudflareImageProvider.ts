import type { ImageProvider, ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";

export const DEFAULT_CLOUDFLARE_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const DEFAULT_STEPS = 4;

export interface CloudflareWorkersAIResponse {
  success: boolean;
  errors: Array<{ code?: number; message?: string }>;
  result?: { image?: string };
}

export interface CloudflareImageClient {
  run(req: { model: string; prompt: string; steps: number; signal: AbortSignal }): Promise<CloudflareWorkersAIResponse>;
}

/**
 * Maps the Workers AI REST response to this project's `ProviderError`
 * codes. Workers AI returns HTTP 200 with `success: false` for some
 * failures (its own safety filter) and real HTTP error codes for others
 * (auth, rate limit) -- both paths are checked, per Cloudflare's own API
 * reference and confirmed against a real 400 "NSFW content" response while
 * building this adapter.
 */
function classifyResponse(status: number, body: CloudflareWorkersAIResponse | null): ProviderError {
  const firstError = body?.errors?.[0];
  const code = firstError?.code;
  const message = firstError?.message ?? "";

  // Workers AI error code 8007 is its own safety-filter rejection (observed
  // directly: "Input prompt contains NSFW content").
  if (code === 8007 || /nsfw/i.test(message)) {
    return new ProviderError("SAFETY_BLOCKED", `Cloudflare Workers AI blocked the image request: ${message}`);
  }
  if (status === 429) {
    return new ProviderError("RATE_LIMITED", `Cloudflare Workers AI request limit reached${message ? `: ${message}` : ""}`);
  }
  if (status === 401 || status === 403) {
    return new ProviderError("AUTH_INVALID", `Cloudflare Workers AI credential was rejected${message ? `: ${message}` : ""}`);
  }
  if (status === 400) {
    return new ProviderError("BAD_INPUT", `Cloudflare Workers AI rejected the image request${message ? `: ${message}` : ""}`);
  }
  // Cloudflare's own free daily Neuron allowance is exhausted mid-day, not a
  // per-minute rate limit -- its account usage page is the only place to
  // confirm remaining allowance (no quota-check endpoint equivalent to HF's
  // ZeroGPU one), so this is inferred from the response text rather than a
  // dedicated status code.
  if (/neuron|daily limit|usage limit/i.test(message)) {
    return new ProviderError("QUOTA_EXHAUSTED", `Cloudflare Workers AI daily free allowance is exhausted${message ? `: ${message}` : ""}`);
  }
  if (status >= 500) {
    return new ProviderError("PROVIDER_UNAVAILABLE", `Cloudflare Workers AI returned HTTP ${status}`);
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", `Cloudflare Workers AI request failed${message ? `: ${message}` : ""}`);
}

function realClient(apiToken: string, accountId: string): CloudflareImageClient {
  return {
    async run(req) {
      let res: Response;
      try {
        res = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${req.model}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
            signal: req.signal,
            body: JSON.stringify({ prompt: req.prompt, steps: req.steps }),
          },
        );
      } catch (err) {
        if (req.signal.aborted) throw new ProviderError("CANCELLED", "Cloudflare image request was cancelled");
        throw new ProviderError(
          "PROVIDER_UNAVAILABLE",
          `Cloudflare Workers AI request failed to send: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      let body: CloudflareWorkersAIResponse | null;
      try {
        body = (await res.json()) as CloudflareWorkersAIResponse;
      } catch {
        body = null;
      }

      if (!res.ok || !body?.success) {
        throw classifyResponse(res.status, body);
      }
      return body;
    },
  };
}

/**
 * Real `ImageProvider` for Cloudflare Workers AI's free-tier FLUX.1-schnell
 * model (~10,000 Neurons/day free, roughly 55-60 images at the default 4
 * steps used here). No reference-image support -- FLUX.1-schnell is
 * text-to-image only, unlike OpenAI's edit endpoint -- so this provider
 * only ever sends `req.prompt`; any `req.refs` (character/style reference
 * images) are silently unused for this provider specifically. Scenes with
 * reference images still work through the fallback ladder's OpenAI rung,
 * which does support them.
 */
export class CloudflareImageProvider implements ImageProvider {
  id = "cloudflare";
  private model: string;
  private client: CloudflareImageClient;

  constructor(opts: { apiToken: string; accountId: string; model?: string; client?: CloudflareImageClient }) {
    this.model = opts.model ?? process.env.CLOUDFLARE_IMAGE_MODEL ?? DEFAULT_CLOUDFLARE_IMAGE_MODEL;
    this.client = opts.client ?? realClient(opts.apiToken, opts.accountId);
  }

  async generate(
    req: Parameters<ImageProvider["generate"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<ImageProvider["generate"]> {
    if (req.refs.length > 0) {
      // FLUX.1-schnell is text-to-image only -- it cannot take reference
      // images, so it cannot preserve a locked character's appearance.
      // Silently ignoring refs here would quietly produce an
      // off-character image instead of a real failure; fail fast with an
      // immediate-fallback code instead so the ladder moves straight to
      // OpenAI, which does support refs, rather than wasting a retry/
      // backoff cycle on a request this provider can never serve.
      throw new ProviderError(
        "CREDENTIAL_UNAVAILABLE",
        "Cloudflare Workers AI's FLUX.1-schnell does not support reference images",
      );
    }

    const response = await this.client.run({
      model: this.model,
      prompt: req.prompt,
      steps: DEFAULT_STEPS,
      signal: _ctx.signal,
    });

    const encoded = response.result?.image;
    if (!encoded) throw new ProviderError("OUTPUT_INVALID", "Cloudflare Workers AI response contained no image data");

    return {
      image: Buffer.from(encoded, "base64"),
      mime: "image/jpeg",
      meta: { model: this.model, steps: DEFAULT_STEPS },
      // Workers AI's free tier is Neuron-metered, not dollar-billed; no
      // per-call cost in USD to report (recordUsage already treats a
      // missing costUsd as "free/unmetered").
    };
  }
}
