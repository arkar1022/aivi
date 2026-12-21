import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";
import type { MuseImageClient } from "./MuseImageProvider";
import { MuseImageProvider } from "./MuseImageProvider";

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

describe("MuseImageProvider", () => {
  describe("with reference images", () => {
    const req = {
      prompt: "scene prompt text",
      refs: [
        { label: "Grandma Daw Hla", mime: "image/png", data: Buffer.from("ref-bytes-1"), kind: "character" as const },
        { label: "lantern", mime: "image/png", data: Buffer.from("ref-bytes-2"), kind: "object" as const },
      ],
      aspectRatio: "9:16" as const,
    };

    it("sends prompt/model/size and attaches refs as image_url data-URIs under images, never seed", async () => {
      const generate = vi.fn().mockResolvedValue({ image: Buffer.from("image-bytes") });
      const provider = new MuseImageProvider({ apiKey: "unused", model: "muse-image-2.0", client: { generate } });

      const result = await provider.generate({ ...req, seed: 42 }, ctx);

      expect(generate).toHaveBeenCalledTimes(1);
      const input = generate.mock.calls[0]![0] as Record<string, unknown>;
      expect(input).toMatchObject({
        model: "muse-image-2.0",
        prompt: req.prompt,
        size: "1024x1536",
      });
      expect(input.seed).toBeUndefined();
      const images = input.images as { image_url: string }[];
      expect(images).toHaveLength(2);
      expect(images[0]!.image_url).toBe(`data:image/png;base64,${req.refs[0]!.data.toString("base64")}`);
      expect(images[1]!.image_url).toBe(`data:image/png;base64,${req.refs[1]!.data.toString("base64")}`);

      expect(result.image).toEqual(Buffer.from("image-bytes"));
      expect(result.mime).toBe("image/png");
      expect(result.meta).toMatchObject({ model: "muse-image-2.0", seed: 42 });
    });
  });

  describe("with no reference images", () => {
    it("omits the images field entirely (routing realClient to /images/generations) and maps aspectRatio to size", async () => {
      const generate = vi.fn().mockResolvedValue({ image: Buffer.from("image-bytes") });
      const provider = new MuseImageProvider({ apiKey: "unused", client: { generate } });

      await provider.generate({ prompt: "character sheet prompt", refs: [], aspectRatio: "16:9" }, ctx);
      expect((generate.mock.calls[0]![0] as Record<string, unknown>).images).toBeUndefined();
      expect((generate.mock.calls[0]![0] as Record<string, unknown>).size).toBe("1536x1024");

      await provider.generate({ prompt: "character sheet prompt", refs: [], aspectRatio: "1:1" }, ctx);
      expect((generate.mock.calls[1]![0] as Record<string, unknown>).size).toBe("1024x1024");
    });
  });

  it("echoes req.seed in the result meta, since the API never returns one", async () => {
    const generate = vi.fn().mockResolvedValue({ image: Buffer.from("i") });
    const provider = new MuseImageProvider({ apiKey: "unused", client: { generate } });

    const result = await provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1", seed: 99 }, ctx);

    expect((result.meta as Record<string, unknown>).seed).toBe(99);
  });

  it("defaults the returned mime to image/png when the client omits it", async () => {
    const generate = vi.fn().mockResolvedValue({ image: Buffer.from("i") });
    const provider = new MuseImageProvider({ apiKey: "unused", client: { generate } });

    const result = await provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx);

    expect(result.mime).toBe("image/png");
  });

  it("throws OUTPUT_INVALID when the client returns an empty image buffer", async () => {
    const generate = vi.fn().mockResolvedValue({ image: Buffer.alloc(0) });
    const provider = new MuseImageProvider({ apiKey: "unused", client: { generate } });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "OUTPUT_INVALID",
    });
  });

  it("rethrows a ProviderError from the client unchanged", async () => {
    const generate = vi.fn().mockRejectedValue(new ProviderError("RATE_LIMITED", "Meta Muse image request was rate-limited"));
    const provider = new MuseImageProvider({ apiKey: "unused", client: { generate } });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("maps an unclassified client error to PROVIDER_UNAVAILABLE, never the original error or the apiKey", async () => {
    const generate = vi.fn().mockRejectedValue(new Error("network down, apiKey=super-secret-muse-key"));
    const provider = new MuseImageProvider({ apiKey: "super-secret-muse-key", client: { generate } });

    try {
      await provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx);
      throw new Error("expected generate() to reject");
    } catch (err) {
      expect((err as { code?: string }).code).toBe("PROVIDER_UNAVAILABLE");
      expect(String((err as Error).message)).not.toContain("super-secret-muse-key");
    }
  });

  it("forwards ctx.signal to the client's generate call", async () => {
    const generate = vi.fn().mockResolvedValue({ image: Buffer.from("i") });
    const provider = new MuseImageProvider({ apiKey: "unused", client: { generate } });

    await provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx);

    expect(generate.mock.calls[0]![1]).toBe(ctx.signal);
  });

  it("maps a client rejection to CANCELLED when ctx.signal is already aborted", async () => {
    const controller = new AbortController();
    const abortedCtx: ProviderContext = { ...ctx, signal: controller.signal };
    const generate = vi.fn().mockImplementation(() => {
      controller.abort();
      return Promise.reject(new Error("aborted"));
    });
    const provider = new MuseImageProvider({ apiKey: "unused", client: { generate } });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, abortedCtx)).rejects.toMatchObject({
      code: "CANCELLED",
    });
  });

  it("never constructs a real client when a fake MuseImageClient is injected", () => {
    const generate = vi.fn();
    const client: MuseImageClient = { generate };
    expect(() => new MuseImageProvider({ apiKey: "unused", client })).not.toThrow();
  });
});
