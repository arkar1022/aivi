import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import type { FalClient } from "./FalVideoProvider";
import { FalVideoProvider } from "./FalVideoProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "fal",
    label: "test",
    enabled: true,
    status: "HEALTHY",
    maxConcurrency: 1,
    inFlight: 0,
    usedToday: 0,
    priority: 100,
    secret: "unused-in-these-tests",
  },
  signal: new AbortController().signal,
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
};

const baseReq = {
  image: Buffer.from("fake-image-bytes"),
  prompt: "slow gentle push-in, smoke drifting",
  negativePrompt: "fast motion, blurry",
  durationSec: 5,
};

describe("FalVideoProvider", () => {
  it("sends image/prompt/negativePrompt/duration/steps/seed in the request and returns the decoded video", async () => {
    const subscribe = vi.fn().mockResolvedValue({ video: Buffer.from("video-bytes"), seed: 7 });
    const provider = new FalVideoProvider({ apiKey: "unused", model: "fal-ai/test-model", client: { subscribe } });

    const result = await provider.generate({ ...baseReq, steps: 4, seed: 42 }, ctx);

    expect(subscribe).toHaveBeenCalledTimes(1);
    const [endpointId, options] = subscribe.mock.calls[0]!;
    expect(endpointId).toBe("fal-ai/test-model");
    expect(options.input).toMatchObject({
      prompt: baseReq.prompt,
      negative_prompt: baseReq.negativePrompt,
      duration: baseReq.durationSec,
      steps: 4,
      seed: 42,
    });
    expect(options.input.image_url).toContain(baseReq.image.toString("base64"));

    expect(result.video).toEqual(Buffer.from("video-bytes"));
    expect(result.seed).toBe(7);
  });

  it("defaults steps to 4 when req.steps is omitted", async () => {
    const subscribe = vi.fn().mockResolvedValue({ video: Buffer.from("v"), seed: 1 });
    const provider = new FalVideoProvider({ apiKey: "unused", client: { subscribe } });

    await provider.generate(baseReq, ctx);

    expect(subscribe.mock.calls[0]![1].input.steps).toBe(4);
  });

  it("falls back to req.seed in the result when the client returns no seed", async () => {
    const subscribe = vi.fn().mockResolvedValue({ video: Buffer.from("v") });
    const provider = new FalVideoProvider({ apiKey: "unused", client: { subscribe } });

    const result = await provider.generate({ ...baseReq, seed: 99 }, ctx);

    expect(result.seed).toBe(99);
  });

  it("throws OUTPUT_INVALID when the client returns an empty video buffer", async () => {
    const subscribe = vi.fn().mockResolvedValue({ video: Buffer.alloc(0) });
    const provider = new FalVideoProvider({ apiKey: "unused", client: { subscribe } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("maps a thrown HTTP 429 to RATE_LIMITED", async () => {
    const subscribe = vi.fn().mockRejectedValue(Object.assign(new Error("rate limited"), { status: 429 }));
    const provider = new FalVideoProvider({ apiKey: "unused", client: { subscribe } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("maps a thrown HTTP 401/403 to AUTH_INVALID", async () => {
    const subscribe = vi.fn().mockRejectedValue(Object.assign(new Error("forbidden"), { status: 403 }));
    const provider = new FalVideoProvider({ apiKey: "unused", client: { subscribe } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "AUTH_INVALID" });
  });

  it("maps a thrown HTTP 422 to BAD_INPUT", async () => {
    const subscribe = vi.fn().mockRejectedValue(Object.assign(new Error("invalid"), { status: 422 }));
    const provider = new FalVideoProvider({ apiKey: "unused", client: { subscribe } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "BAD_INPUT" });
  });

  it("maps a thrown HTTP 5xx to PROVIDER_UNAVAILABLE", async () => {
    const subscribe = vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { status: 503 }));
    const provider = new FalVideoProvider({ apiKey: "unused", client: { subscribe } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("rethrows an unclassified SDK error as PROVIDER_UNAVAILABLE, never the original error, and never the apiKey", async () => {
    const subscribe = vi.fn().mockRejectedValue(new Error("network down, apiKey=super-secret-fal-key"));
    const provider = new FalVideoProvider({ apiKey: "super-secret-fal-key", client: { subscribe } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    try {
      await provider.generate(baseReq, ctx);
      throw new Error("expected generate() to reject");
    } catch (err) {
      expect(String((err as Error).message)).not.toContain("super-secret-fal-key");
    }
  });
});
