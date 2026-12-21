import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import type { MyanmarTTSClient } from "./MyanmarTTSProvider";
import { MyanmarTTSProvider } from "./MyanmarTTSProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "myanmar_tts",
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

/** A minimal valid 44-byte PCM WAV header followed by `sampleCount` silent
 * 16-bit mono samples at 44.1kHz, so `wavDurationSec`'s byte-math is exact
 * for these tests without depending on a real synthesized file. */
function fakeWav(sampleCount: number): Buffer {
  const header = Buffer.alloc(44);
  const samples = Buffer.alloc(sampleCount * 2);
  return Buffer.concat([header, samples]);
}

function fakeClient(predict: MyanmarTTSClient["predict"]): MyanmarTTSClient {
  return { predict };
}

describe("MyanmarTTSProvider", () => {
  it("has id 'myanmar_tts'", () => {
    expect(new MyanmarTTSProvider().id).toBe("myanmar_tts");
  });

  it("throws OUTPUT_INVALID for an empty/header-only audio file", async () => {
    const provider = new MyanmarTTSProvider({ client: fakeClient(async () => ({ audio: fakeWav(0) })) });
    await expect(
      provider.synthesize({ text: "a b c", voice: "v", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("propagates a ProviderError thrown by the client unchanged", async () => {
    const { ProviderError } = await import("../ProviderError");
    const provider = new MyanmarTTSProvider({
      client: fakeClient(async () => {
        throw new ProviderError("QUOTA_EXHAUSTED", "x");
      }),
    });
    await expect(
      provider.synthesize({ text: "a", voice: "v", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "QUOTA_EXHAUSTED" });
  });

  it("classifies a raw thrown Error by message (quota/sleeping/unauthorized)", async () => {
    const provider = new MyanmarTTSProvider({
      client: fakeClient(async () => {
        throw new Error("Space is sleeping, please wake it up");
      }),
    });
    await expect(
      provider.synthesize({ text: "a", voice: "v", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });
});
