import { describe, expect, it, vi } from "vitest";
import { CancellationErrorCode, ResultReason, SpeechSynthesisBoundaryType } from "microsoft-cognitiveservices-speech-sdk";
import type { ProviderContext } from "../types";
import type { AzureSpeechClient } from "./AzureTTSProvider";
import { AzureTTSProvider, buildAzureSsml } from "./AzureTTSProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "azure_tts",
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

function okResult(audioData = new TextEncoder().encode("fake-audio").buffer) {
  return {
    reason: ResultReason.SynthesizingAudioCompleted,
    audioData,
    audioDurationTicks: 30_000_000, // 3s
    wordBoundaries: [
      { text: "hello", boundaryType: SpeechSynthesisBoundaryType.Word, audioOffsetTicks: 0, durationTicks: 5_000_000 },
      {
        text: "world",
        boundaryType: SpeechSynthesisBoundaryType.Word,
        audioOffsetTicks: 10_000_000,
        durationTicks: 5_000_000,
      },
    ],
  };
}

function fakeClient(synthesizeSsml: AzureSpeechClient["synthesizeSsml"]): AzureSpeechClient {
  return { synthesizeSsml };
}

describe("buildAzureSsml", () => {
  it("embeds the voice, locale inferred from the voice name, ratePercent, and escapes XML-sensitive text", () => {
    const ssml = buildAzureSsml("en-US-AriaNeural", 'say "hi" & <bye>', 15);
    expect(ssml).toContain('xml:lang="en-US"');
    expect(ssml).toContain('<voice name="en-US-AriaNeural">');
    expect(ssml).toContain('<prosody rate="+15%">');
    expect(ssml).toContain("say &quot;hi&quot; &amp; &lt;bye&gt;");
  });

  it("renders normalizeBurmeseText's pause markers as real SSML <break> tags, not literal escaped text", () => {
    const ssml = buildAzureSsml("my-MM-NilarNeural", "ဟုတ်ကဲ့[[pause:long]] ဟုတ်ကဲ့[[pause:short]]", 0);
    expect(ssml).toContain('<break time="500ms"/>');
    expect(ssml).toContain('<break time="250ms"/>');
    expect(ssml).not.toContain("[[pause:");
    expect(ssml).not.toContain("&lt;break");
  });

  it("renders a negative ratePercent without a leading +", () => {
    const ssml = buildAzureSsml("en-US-AriaNeural", "slow down", -10);
    expect(ssml).toContain('rate="-10%"');
  });

  it("escapes XML-sensitive characters in voice (Project.voiceId is unconstrained user input), never injecting raw SSML", () => {
    const maliciousVoice = 'x"><prosody rate="+200%"><audio src="https://attacker.example/x"/></prosody><voice name=\'y';
    const ssml = buildAzureSsml(maliciousVoice, "hello", 0);

    // The raw, unescaped payload must never appear verbatim in the output.
    expect(ssml).not.toContain(maliciousVoice);
    expect(ssml).not.toContain('<prosody rate="+200%">');
    expect(ssml).not.toContain("<audio src=");

    // The escaped form is embedded as inert attribute text instead.
    expect(ssml).toContain(
      "x&quot;&gt;&lt;prosody rate=&quot;+200%&quot;&gt;&lt;audio src=&quot;https://attacker.example/x&quot;/&gt;&lt;/prosody&gt;&lt;voice name=&apos;y",
    );
  });
});

describe("AzureTTSProvider", () => {
  it("sends the built SSML and the requested format to the client", async () => {
    const synthesizeSsml = vi.fn().mockResolvedValue(okResult());
    const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

    await provider.synthesize({ text: "hello world", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx);

    expect(synthesizeSsml).toHaveBeenCalledTimes(1);
    const [ssml, format] = synthesizeSsml.mock.calls[0]!;
    expect(ssml).toContain("hello world");
    expect(format).toBe("mp3");
  });

  it("returns the decoded audio buffer, duration from audioDurationTicks, and word boundaries converted to seconds", async () => {
    const synthesizeSsml = vi.fn().mockResolvedValue(okResult());
    const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

    const result = await provider.synthesize(
      { text: "hello world", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" },
      ctx,
    );

    expect(result.audio).toEqual(Buffer.from("fake-audio"));
    expect(result.durationSec).toBe(3);
    expect(result.words).toEqual([
      { text: "hello", start: 0, end: 0.5 },
      { text: "world", start: 1, end: 1.5 },
    ]);
  });

  it("filters out non-Word boundary types (punctuation/sentence) from the returned words", async () => {
    const synthesizeSsml = vi.fn().mockResolvedValue({
      reason: ResultReason.SynthesizingAudioCompleted,
      audioData: new TextEncoder().encode("a").buffer,
      audioDurationTicks: 10_000_000,
      wordBoundaries: [
        {
          text: "hello",
          boundaryType: SpeechSynthesisBoundaryType.Word,
          audioOffsetTicks: 0,
          durationTicks: 5_000_000,
        },
        {
          text: ",",
          boundaryType: SpeechSynthesisBoundaryType.Punctuation,
          audioOffsetTicks: 5_000_000,
          durationTicks: 1_000_000,
        },
      ],
    });
    const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

    const result = await provider.synthesize({ text: "hello,", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx);

    expect(result.words).toEqual([{ text: "hello", start: 0, end: 0.5 }]);
  });

  it("maps a Canceled result with AuthenticationFailure to AUTH_INVALID, never leaking apiKey", async () => {
    const synthesizeSsml = vi.fn().mockResolvedValue({
      reason: ResultReason.Canceled,
      wordBoundaries: [],
      errorCode: CancellationErrorCode.AuthenticationFailure,
      errorDetails: "invalid subscription key",
    });
    const provider = new AzureTTSProvider({ apiKey: "super-secret-key", client: fakeClient(synthesizeSsml) });

    await expect(
      provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "AUTH_INVALID" });

    try {
      await provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx);
    } catch (err) {
      expect(String((err as Error).message)).not.toContain("super-secret-key");
      expect(JSON.stringify(err)).not.toContain("super-secret-key");
    }
  });

  it("maps a Canceled result with Forbidden to AUTH_INVALID", async () => {
    const synthesizeSsml = vi.fn().mockResolvedValue({
      reason: ResultReason.Canceled,
      wordBoundaries: [],
      errorCode: CancellationErrorCode.Forbidden,
    });
    const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

    await expect(
      provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "AUTH_INVALID" });
  });

  it("maps a Canceled result with TooManyRequests to RATE_LIMITED", async () => {
    const synthesizeSsml = vi.fn().mockResolvedValue({
      reason: ResultReason.Canceled,
      wordBoundaries: [],
      errorCode: CancellationErrorCode.TooManyRequests,
    });
    const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

    await expect(
      provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("maps a Canceled result with ServiceError/ServiceTimeout/ConnectionFailure to PROVIDER_UNAVAILABLE", async () => {
    for (const errorCode of [
      CancellationErrorCode.ServiceError,
      CancellationErrorCode.ServiceTimeout,
      CancellationErrorCode.ConnectionFailure,
      CancellationErrorCode.RuntimeError,
    ]) {
      const synthesizeSsml = vi.fn().mockResolvedValue({ reason: ResultReason.Canceled, wordBoundaries: [], errorCode });
      const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

      await expect(
        provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
      ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    }
  });

  it("maps a Canceled result with BadRequestParameters to BAD_INPUT", async () => {
    const synthesizeSsml = vi.fn().mockResolvedValue({
      reason: ResultReason.Canceled,
      wordBoundaries: [],
      errorCode: CancellationErrorCode.BadRequestParameters,
    });
    const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

    await expect(
      provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "BAD_INPUT" });
  });

  it("rethrows an unclassified thrown error as PROVIDER_UNAVAILABLE, never the original error", async () => {
    const synthesizeSsml = vi.fn().mockRejectedValue(new Error("network down"));
    const provider = new AzureTTSProvider({ apiKey: "unused", client: fakeClient(synthesizeSsml) });

    await expect(
      provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });
});
