import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import { ProviderError } from "../ProviderError";
import type { MuseVoiceClient } from "./MuseVoiceProvider";
import { MuseVoiceProvider } from "./MuseVoiceProvider";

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

// 24kHz mono 16-bit PCM, 0.5s of silence -- enough bytes to exercise the
// duration/word-timing math without needing real speech.
function fakePcm(seconds: number): Buffer {
  return Buffer.alloc(Math.round(seconds * 24_000 * 2));
}

function fakeClient(opts: {
  speak?: MuseVoiceClient["speak"];
}): MuseVoiceClient {
  return {
    speak: opts.speak ?? vi.fn().mockResolvedValue({ audioPcm: fakePcm(1), transcript: "" }),
  };
}

describe("MuseVoiceProvider", () => {
  it("has id 'muse'", () => {
    const provider = new MuseVoiceProvider({ apiKey: "key", client: fakeClient({}) });
    expect(provider.id).toBe("muse");
  });

  it("sends a developer-instruction request wrapping req.text verbatim (Task 2 spike's verified phrasing)", async () => {
    const speak = vi.fn().mockResolvedValue({ audioPcm: fakePcm(1), transcript: "" });
    const provider = new MuseVoiceProvider({ apiKey: "key", client: fakeClient({ speak }) });

    await provider.synthesize({ text: "မင်္ဂလာပါ", voice: "unused", ratePercent: 10, format: "mp3" }, ctx);

    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0]![0]).toBe('Say exactly this, word for word, in Burmese, with no additions: "မင်္ဂလာပါ"');
  });

  it("maps PCM16/24kHz audio length into durationSec and an even-split words array over req.text", async () => {
    const provider = new MuseVoiceProvider({
      apiKey: "key",
      client: fakeClient({ speak: vi.fn().mockResolvedValue({ audioPcm: fakePcm(2), transcript: "irrelevant" }) }),
    });

    const result = await provider.synthesize({ text: "one two three four", voice: "unused", ratePercent: 0, format: "wav" }, ctx);

    expect(result.durationSec).toBeCloseTo(2, 5);
    expect(result.words).toEqual([
      { text: "one", start: 0, end: 0.5 },
      { text: "two", start: 0.5, end: 1 },
      { text: "three", start: 1, end: 1.5 },
      { text: "four", start: 1.5, end: 2 },
    ]);
  });

  it("returns a playable WAV (RIFF/WAVE header) unchanged in length+44 when format is 'wav'", async () => {
    const provider = new MuseVoiceProvider({
      apiKey: "key",
      client: fakeClient({ speak: vi.fn().mockResolvedValue({ audioPcm: fakePcm(1), transcript: "" }) }),
    });

    const result = await provider.synthesize({ text: "hi", voice: "unused", ratePercent: 0, format: "wav" }, ctx);

    expect(result.audio.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(result.audio.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(result.audio.length).toBe(fakePcm(1).length + 44);
  });

  it("ignores req.voice and req.ratePercent (the protocol exposes neither)", async () => {
    const speak = vi.fn().mockResolvedValue({ audioPcm: fakePcm(1), transcript: "" });
    const provider = new MuseVoiceProvider({ apiKey: "key", client: fakeClient({ speak }) });

    await provider.synthesize({ text: "hello", voice: "some-voice-name", ratePercent: 50, format: "mp3" }, ctx);

    // The only argument `speak` ever receives is the instruction text --
    // proving voice/ratePercent never reach the client.
    expect(speak.mock.calls[0]).toHaveLength(1);
  });

  it("throws OUTPUT_INVALID when the client resolves with no audio", async () => {
    const provider = new MuseVoiceProvider({
      apiKey: "key",
      client: fakeClient({ speak: vi.fn().mockResolvedValue({ audioPcm: Buffer.alloc(0), transcript: "" }) }),
    });

    await expect(provider.synthesize({ text: "hi", voice: "unused", ratePercent: 0, format: "wav" }, ctx)).rejects.toMatchObject({
      code: "OUTPUT_INVALID",
    });
  });

  it("passes a ProviderError thrown by the client straight through", async () => {
    const provider = new MuseVoiceProvider({
      apiKey: "key",
      client: fakeClient({ speak: vi.fn().mockRejectedValue(new ProviderError("AUTH_INVALID", "bad key")) }),
    });

    await expect(provider.synthesize({ text: "hi", voice: "unused", ratePercent: 0, format: "wav" }, ctx)).rejects.toMatchObject({
      code: "AUTH_INVALID",
    });
  });

  it("wraps a non-ProviderError client failure as PROVIDER_UNAVAILABLE", async () => {
    const provider = new MuseVoiceProvider({
      apiKey: "key",
      client: fakeClient({ speak: vi.fn().mockRejectedValue(new Error("socket reset")) }),
    });

    await expect(provider.synthesize({ text: "hi", voice: "unused", ratePercent: 0, format: "wav" }, ctx)).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
  });
});
