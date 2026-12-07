import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import type { GeminiContentClient } from "./GeminiImageProvider";
import { GeminiImageProvider } from "./GeminiImageProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "gemini",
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

function fakeClient(
  generateContent: GeminiContentClient["models"]["generateContent"],
): GeminiContentClient {
  return { models: { generateContent } };
}

function okResponse(data = "ZmFrZS1pbWFnZS1ieXRlcw==") {
  return {
    candidates: [
      {
        finishReason: "STOP",
        content: { parts: [{ inlineData: { mimeType: "image/png", data } }] },
      },
    ],
  };
}

describe("GeminiImageProvider", () => {
  it("sends refs as [text, inlineData] pairs before the prompt text, and passes aspectRatio through", async () => {
    const generateContent = vi.fn().mockResolvedValue(okResponse());
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await provider.generate(
      {
        prompt: "scene prompt text",
        refs: [{ label: "Grandma Daw Hla", mime: "image/png", data: Buffer.from("ref-bytes") }],
        aspectRatio: "9:16",
      },
      ctx,
    );

    expect(generateContent).toHaveBeenCalledTimes(1);
    const call = generateContent.mock.calls[0]![0];
    expect(call.config).toEqual({ responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "9:16" } });
    expect(call.contents).toEqual([
      {
        role: "user",
        parts: [
          { text: "Reference for Grandma Daw Hla: keep this exact appearance." },
          { inlineData: { mimeType: "image/png", data: Buffer.from("ref-bytes").toString("base64") } },
          { text: "scene prompt text" },
        ],
      },
    ]);
  });

  it("omits the 'Reference for X' text part when a ref's label is empty (§7.1 character-sheet refs)", async () => {
    const generateContent = vi.fn().mockResolvedValue(okResponse());
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await provider.generate(
      {
        prompt: "character sheet prompt",
        refs: [{ label: "", mime: "image/png", data: Buffer.from("ref-bytes") }],
        aspectRatio: "1:1",
      },
      ctx,
    );

    const call = generateContent.mock.calls[0]![0];
    expect(call.contents).toEqual([
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "image/png", data: Buffer.from("ref-bytes").toString("base64") } },
          { text: "character sheet prompt" },
        ],
      },
    ]);
  });

  it("still sends the 'Reference for X' text part when a ref's label is non-empty (§7.2 scene-image refs)", async () => {
    const generateContent = vi.fn().mockResolvedValue(okResponse());
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await provider.generate(
      {
        prompt: "scene prompt text",
        refs: [{ label: "Grandma Daw Hla", mime: "image/png", data: Buffer.from("ref-bytes") }],
        aspectRatio: "9:16",
      },
      ctx,
    );

    const call = generateContent.mock.calls[0]![0];
    expect(call.contents[0].parts[0]).toEqual({ text: "Reference for Grandma Daw Hla: keep this exact appearance." });
  });

  it("sends the bare prompt-only form when there are no refs", async () => {
    const generateContent = vi.fn().mockResolvedValue(okResponse());
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await provider.generate({ prompt: "character sheet prompt", refs: [], aspectRatio: "1:1" }, ctx);

    const call = generateContent.mock.calls[0]![0];
    expect(call.contents).toEqual([{ role: "user", parts: [{ text: "character sheet prompt" }] }]);
  });

  it("returns the decoded image buffer and mime from a successful response", async () => {
    const generateContent = vi.fn().mockResolvedValue(okResponse(Buffer.from("hello").toString("base64")));
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    const result = await provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx);

    expect(result.image).toEqual(Buffer.from("hello"));
    expect(result.mime).toBe("image/png");
  });

  it("throws SAFETY_BLOCKED when there is no inlineData part and finishReason is SAFETY", async () => {
    const generateContent = vi.fn().mockResolvedValue({
      candidates: [{ finishReason: "SAFETY", content: { parts: [] } }],
    });
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "SAFETY_BLOCKED",
    });
  });

  it("throws OUTPUT_INVALID when there is no inlineData part and finishReason is not SAFETY", async () => {
    const generateContent = vi.fn().mockResolvedValue({
      candidates: [{ finishReason: "STOP", content: { parts: [] } }],
    });
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "OUTPUT_INVALID",
    });
  });

  it("maps a thrown HTTP 429 to RATE_LIMITED", async () => {
    const generateContent = vi.fn().mockRejectedValue(Object.assign(new Error("rate limited"), { status: 429 }));
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });

  it("maps a thrown HTTP 401/403 to AUTH_INVALID", async () => {
    const generateContent = vi.fn().mockRejectedValue(Object.assign(new Error("forbidden"), { status: 403 }));
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "AUTH_INVALID",
    });
  });

  it("maps a thrown HTTP 5xx to PROVIDER_UNAVAILABLE", async () => {
    const generateContent = vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { status: 503 }));
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
  });

  it("rethrows an unclassified SDK error as PROVIDER_UNAVAILABLE, never the original error", async () => {
    const generateContent = vi.fn().mockRejectedValue(new Error("network down"));
    const provider = new GeminiImageProvider({ apiKey: "unused", client: fakeClient(generateContent) });

    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
  });
});
