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
};

describe("MuseVideoProvider", () => {
  describe("with req.image (animate path)", () => {
    it("sends image/prompt/negativePrompt/duration/steps/seed and returns the decoded video", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("video-bytes"), seed: 7 });
      const provider = new MuseVideoProvider({ apiKey: "unused", model: "muse-video-2.0", client: { generate } });

      const result = await provider.generate({ ...baseReq, steps: 4, seed: 42 }, ctx);

      expect(generate).toHaveBeenCalledTimes(1);
      const input = generate.mock.calls[0]![0] as Record<string, unknown>;
      expect(input).toMatchObject({
        model: "muse-video-2.0",
        prompt: baseReq.prompt,
        negative_prompt: baseReq.negativePrompt,
        duration_seconds: baseReq.durationSec,
        steps: 4,
        seed: 42,
      });
      expect(input.image).toContain(baseReq.image.toString("base64"));
      expect(input.reference_images).toBeUndefined();

      expect(result.video).toEqual(Buffer.from("video-bytes"));
      expect(result.seed).toBe(7);
      expect(result.meta).toMatchObject({ mode: "animate" });
    });

    it("defaults steps to 4 when req.steps is omitted", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("v"), seed: 1 });
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      await provider.generate(baseReq, ctx);

      expect((generate.mock.calls[0]![0] as Record<string, unknown>).steps).toBe(4);
    });
  });

  describe("without req.image, with refs (Muse-motion direct path)", () => {
    const directReq = {
      prompt: "a lantern floating over a river at dusk",
      negativePrompt: "blurry, distorted",
      durationSec: 5,
      refs: [
        { label: "hero", mime: "image/png", data: Buffer.from("ref-bytes-1"), kind: "character" as const },
        { label: "lantern", mime: "image/png", data: Buffer.from("ref-bytes-2"), kind: "object" as const },
      ],
    };

    it("sends prompt/negativePrompt/duration + reference_images with no image field", async () => {
      const generate = vi.fn().mockResolvedValue({ video: Buffer.from("video-bytes"), seed: 11 });
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      const result = await provider.generate(directReq, ctx);

      expect(generate).toHaveBeenCalledTimes(1);
      const input = generate.mock.calls[0]![0] as Record<string, unknown>;
      expect(input.image).toBeUndefined();
      expect(input).toMatchObject({
        prompt: directReq.prompt,
        negative_prompt: directReq.negativePrompt,
        duration_seconds: directReq.durationSec,
      });
      const refs = input.reference_images as { label: string; kind?: string; data: string }[];
      expect(refs).toHaveLength(2);
      expect(refs[0]!.label).toBe("hero");
      expect(refs[0]!.kind).toBe("character");
      expect(refs[0]!.data).toContain(directReq.refs[0]!.data.toString("base64"));
      expect(refs[1]!.label).toBe("lantern");

      expect(result.video).toEqual(Buffer.from("video-bytes"));
      expect(result.meta).toMatchObject({ mode: "direct" });
    });

    it("throws BAD_INPUT when both image and refs are missing", async () => {
      const generate = vi.fn();
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      await expect(
        provider.generate({ prompt: "", negativePrompt: "n", durationSec: 5 }, ctx),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
      expect(generate).not.toHaveBeenCalled();
    });

    it("throws BAD_INPUT when a prompt is supplied but both image and refs are absent", async () => {
      const generate = vi.fn();
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      await expect(
        provider.generate({ prompt: "a lantern floating over a river at dusk", negativePrompt: "n", durationSec: 5 }, ctx),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
      expect(generate).not.toHaveBeenCalled();
    });

    it("throws BAD_INPUT when refs is an empty array and image is absent", async () => {
      const generate = vi.fn();
      const provider = new MuseVideoProvider({ apiKey: "unused", client: { generate } });

      await expect(
        provider.generate({ prompt: "a lantern floating over a river at dusk", negativePrompt: "n", durationSec: 5, refs: [] }, ctx),
      ).rejects.toMatchObject({ code: "BAD_INPUT" });
      expect(generate).not.toHaveBeenCalled();
    });
  });

  it("falls back to req.seed in the result when the client returns no seed", async () => {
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

  it("never constructs a real client when a fake MuseVideoClient is injected", () => {
    const generate = vi.fn();
    const client: MuseVideoClient = { generate };
    expect(() => new MuseVideoProvider({ apiKey: "unused", client })).not.toThrow();
  });
});
