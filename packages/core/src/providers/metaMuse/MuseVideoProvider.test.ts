import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";
import type { MuseVideoClient } from "./MuseVideoProvider";
import { MuseVideoProvider } from "./MuseVideoProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "meta_muse",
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
  aspectRatio: "16:9" as const,
};

describe("MuseVideoProvider", () => {
  describe("with req.image (animate path)", () => {
    it("sends model/prompt/duration/ratio and the image as one reference_images entry, never negative_prompt/steps/seed", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("video-bytes") });
      const provider = new MuseVideoProvider({ apiKey: "unused", model: "muse-video-2.0", client: { generate } });

      const result = await provider.generate({ ...baseReq, steps: 4, seed: 42 }, ctx);

      expect(generate).toHaveBeenCalledTimes(1);
      const input = generate.mock.calls[0]![0] as Record<string, unknown>;
      expect(input).toMatchObject({
        model: "muse-video-2.0",
        prompt: baseReq.prompt,
        duration: baseReq.durationSec,
        ratio: "16:9",
      });
      expect(input.negative_prompt).toBeUndefined();
      expect(input.steps).toBeUndefined();
      expect(input.seed).toBeUndefined();
      expect(input.image).toBeUndefined();
      const refs = input.reference_images as { image_url: string }[];
      expect(refs).toHaveLength(1);
      expect(refs[0]!.image_url).toContain(baseReq.image.toString("base64"));

      expect(result.video).toEqual(Buffer.from("video-bytes"));
      expect(result.seed).toBe(42);
      expect(result.meta).toMatchObject({ mode: "animate" });
    });

    it("forwards ctx.signal to the client's generate call", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("v") });
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      await provider.generate(baseReq, ctx);

      expect(generate.mock.calls[0]![1]).toBe(ctx.signal);
    });

    it("defaults ratio to 16:9 when req.aspectRatio is omitted", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("v") });
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      const { aspectRatio: _omit, ...reqWithoutAspect } = baseReq;
      await provider.generate(reqWithoutAspect, ctx);

      expect((generate.mock.calls[0]![0] as Record<string, unknown>).ratio).toBe("16:9");
    });
  });

  describe("without req.image, with refs (Muse-motion direct path)", () => {
    const directReq = {
      prompt: "a lantern floating over a river at dusk",
      negativePrompt: "blurry, distorted",
      durationSec: 5,
      aspectRatio: "9:16" as const,
      refs: [
        { label: "hero", mime: "image/png", data: Buffer.from("ref-bytes-1"), kind: "character" as const },
        { label: "lantern", mime: "image/png", data: Buffer.from("ref-bytes-2"), kind: "object" as const },
      ],
    };

    it("sends prompt/duration/ratio + reference_images built from req.refs only", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("video-bytes") });
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      const result = await provider.generate(directReq, ctx);

      expect(generate).toHaveBeenCalledTimes(1);
      const input = generate.mock.calls[0]![0] as Record<string, unknown>;
      expect(input.image).toBeUndefined();
      expect(input).toMatchObject({
        prompt: directReq.prompt,
        duration: directReq.durationSec,
        ratio: "9:16",
      });
      const refs = input.reference_images as { image_url: string }[];
      expect(refs).toHaveLength(2);
      expect(refs[0]!.image_url).toContain(directReq.refs[0]!.data.toString("base64"));
      expect(refs[1]!.image_url).toContain(directReq.refs[1]!.data.toString("base64"));

      expect(result.video).toEqual(Buffer.from("video-bytes"));
      expect(result.meta).toMatchObject({ mode: "direct" });
    });

    it("sends the request with no reference_images field when both image and refs are absent (verified live: Muse accepts a bare prompt)", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("video-bytes") });
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      const result = await provider.generate(
        { prompt: "a quiet alley at dusk, no characters", negativePrompt: "n", durationSec: 5, aspectRatio: "9:16" },
        ctx,
      );

      expect(generate).toHaveBeenCalledTimes(1);
      const input = generate.mock.calls[0]![0] as Record<string, unknown>;
      expect(input.reference_images).toBeUndefined();
      expect(input.image).toBeUndefined();
      expect(result.video).toEqual(Buffer.from("video-bytes"));
      expect(result.meta).toMatchObject({ mode: "direct" });
    });

    it("also omits reference_images when refs is an empty array and image is absent", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("v") });
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      await provider.generate({ prompt: "a lantern floating over a river at dusk", negativePrompt: "n", durationSec: 5, refs: [] }, ctx);

      expect((generate.mock.calls[0]![0] as Record<string, unknown>).reference_images).toBeUndefined();
    });
  });

  it("echoes req.seed in the result, since the API never returns one", async () => {
    const generate = vi.fn().mockResolvedValue({ video: Buffer.from("v") });
    const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

    const result = await provider.generate({ ...baseReq, seed: 99 }, ctx);

    expect(result.seed).toBe(99);
  });

  it("throws OUTPUT_INVALID when the client returns an empty video buffer", async () => {
    const generate = vi.fn().mockResolvedValue({ video: Buffer.alloc(0) });
    const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("rethrows a ProviderError from the client unchanged", async () => {
    const generate = vi.fn().mockRejectedValue(new ProviderError("RATE_LIMITED", "Meta Muse video request was rate-limited"));
    const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("maps an unclassified client error to PROVIDER_UNAVAILABLE, never the original error or the apiKey", async () => {
    const generate = vi.fn().mockRejectedValue(new Error("network down, apiKey=super-secret-muse-key"));
    const provider = new MuseVideoProvider({ apiKey: "super-secret-muse-key", client: { generate } });

    try {
      await provider.generate(baseReq, ctx);
      throw new Error("expected generate() to reject");
    } catch (err) {
      expect((err as { code?: string }).code).toBe("PROVIDER_UNAVAILABLE");
      expect(String((err as Error).message)).not.toContain("super-secret-muse-key");
    }
  });

  it("maps a client rejection to CANCELLED when ctx.signal is already aborted", async () => {
    const controller = new AbortController();
    const abortedCtx: ProviderContext = { ...ctx, signal: controller.signal };
    const generate = vi.fn().mockImplementation(() => {
      controller.abort();
      return Promise.reject(new Error("aborted"));
    });
    const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

    await expect(provider.generate(baseReq, abortedCtx)).rejects.toMatchObject({ code: "CANCELLED" });
  });

  it("never constructs a real client when a fake MuseVideoClient is injected", () => {
    const generate = vi.fn();
    const client: MuseVideoClient = { generate };
    expect(() => new MuseVideoProvider({ apiKey: "unused", client })).not.toThrow();
  });
});
