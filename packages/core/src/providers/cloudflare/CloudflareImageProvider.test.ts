import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import type { CloudflareImageClient } from "./CloudflareImageProvider";
import { CloudflareImageProvider } from "./CloudflareImageProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "cloudflare_images",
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

function fakeClient(run: CloudflareImageClient["run"]): CloudflareImageClient {
  return { run };
}

describe("CloudflareImageProvider", () => {
  it("has id 'cloudflare'", () => {
    expect(new CloudflareImageProvider({ apiToken: "t", accountId: "a" }).id).toBe("cloudflare");
  });

  it("decodes a successful response's base64 image and tags it with the model used", async () => {
    const base64 = Buffer.from("fake-jpeg-bytes").toString("base64");
    const provider = new CloudflareImageProvider({
      apiToken: "t",
      accountId: "a",
      client: fakeClient(async () => ({ success: true, errors: [], result: { image: base64 } })),
    });
    const result = await provider.generate({ prompt: "p", refs: [], aspectRatio: "9:16" }, ctx);
    expect(result.image.toString()).toBe("fake-jpeg-bytes");
    expect(result.mime).toBe("image/jpeg");
    expect(result.meta.model).toContain("flux-1-schnell");
  });

  it("throws OUTPUT_INVALID when the response has no image", async () => {
    const provider = new CloudflareImageProvider({
      apiToken: "t",
      accountId: "a",
      client: fakeClient(async () => ({ success: true, errors: [], result: {} })),
    });
    await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "OUTPUT_INVALID",
    });
  });

  it("classifies a thrown AUTH_INVALID/RATE_LIMITED/SAFETY_BLOCKED error from the client", async () => {
    const { ProviderError } = await import("../ProviderError");
    for (const code of ["AUTH_INVALID", "RATE_LIMITED", "SAFETY_BLOCKED"] as const) {
      const provider = new CloudflareImageProvider({
        apiToken: "t",
        accountId: "a",
        client: fakeClient(async () => {
          throw new ProviderError(code, "x");
        }),
      });
      await expect(provider.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({ code });
    }
  });
});
