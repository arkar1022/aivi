import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import type { EdgeSpeechClient } from "./EdgeTTSProvider";
import { EdgeTTSProvider } from "./EdgeTTSProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "edge_tts",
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

/** A Readable that emits each `chunks` entry as its own `data` event, then ends. */
function readableFromChunks(chunks: Buffer[]): Readable {
  let i = 0;
  return new Readable({
    read() {
      if (i < chunks.length) {
        this.push(chunks[i]!);
        i += 1;
      } else {
        this.push(null);
      }
    },
  });
}

function metadataMessage(type: string, offset: number, duration: number, text: string): Buffer {
  return Buffer.from(
    JSON.stringify({ Metadata: [{ Type: type, Data: { Offset: offset, Duration: duration, text: { Text: text } } }] }),
  );
}

function fakeClient(opts: {
  audioChunks?: Buffer[];
  metadataChunks?: Buffer[] | null;
  setMetadata?: EdgeSpeechClient["setMetadata"];
  toStream?: EdgeSpeechClient["toStream"];
}): EdgeSpeechClient {
  return {
    setMetadata: opts.setMetadata ?? vi.fn().mockResolvedValue(undefined),
    toStream:
      opts.toStream ??
      vi.fn().mockReturnValue({
        audioStream: readableFromChunks(opts.audioChunks ?? [Buffer.from("fake-audio")]),
        metadataStream: opts.metadataChunks === null ? null : readableFromChunks(opts.metadataChunks ?? []),
      }),
  };
}

describe("EdgeTTSProvider", () => {
  it("has id 'edge' and takes no credential", () => {
    const provider = new EdgeTTSProvider({ client: fakeClient({}) });
    expect(provider.id).toBe("edge");
  });

  it("passes the escaped text and ratePercent as a '+N%'/'-N%' string to toStream", async () => {
    const toStream = vi.fn().mockReturnValue({
      audioStream: readableFromChunks([Buffer.from("a")]),
      metadataStream: null,
    });
    const provider = new EdgeTTSProvider({ client: fakeClient({ toStream }) });

    await provider.synthesize({ text: 'say "hi" & <bye>', voice: "en-US-AriaNeural", ratePercent: 12, format: "mp3" }, ctx);

    expect(toStream).toHaveBeenCalledTimes(1);
    const [input, options] = toStream.mock.calls[0]!;
    expect(input).toBe("say &quot;hi&quot; &amp; &lt;bye&gt;");
    expect(options).toEqual({ rate: "+12%" });
  });

  it("renders pause markers as Burmese punctuation supported by Edge Read Aloud", async () => {
    const toStream = vi.fn().mockReturnValue({
      audioStream: readableFromChunks([Buffer.from("a")]),
      metadataStream: null,
    });
    const provider = new EdgeTTSProvider({ client: fakeClient({ toStream }) });

    await provider.synthesize(
      { text: "ဟုတ်ကဲ့[[pause:long]] ဟုတ်ကဲ့[[pause:short]]", voice: "my-MM-NilarNeural", ratePercent: 0, format: "mp3" },
      ctx,
    );

    const [input] = toStream.mock.calls[0]!;
    expect(input).toContain("ဟုတ်ကဲ့။ ဟုတ်ကဲ့၊");
    expect(input).not.toContain("[[pause:");
    expect(input).not.toContain("<break");
  });

  it("derives words from the metadata stream's WordBoundary events (ticks -> seconds)", async () => {
    const provider = new EdgeTTSProvider({
      client: fakeClient({
        audioChunks: [Buffer.from("fake-audio-bytes")],
        metadataChunks: [metadataMessage("WordBoundary", 0, 5_000_000, "hello"), metadataMessage("WordBoundary", 10_000_000, 5_000_000, "world")],
      }),
    });

    const result = await provider.synthesize(
      { text: "hello world", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" },
      ctx,
    );

    expect(result.audio).toEqual(Buffer.from("fake-audio-bytes"));
    expect(result.words).toEqual([
      { text: "hello", start: 0, end: 0.5 },
      { text: "world", start: 1, end: 1.5 },
    ]);
    expect(result.durationSec).toBe(1.5);
  });

  it("collects metadata while audio is still streaming so an early metadata close cannot hang synthesis", async () => {
    let emittedAudio = false;
    const audioStream = new Readable({
      read() {
        if (emittedAudio) return;
        emittedAudio = true;
        setTimeout(() => {
          this.push(Buffer.from("audio"));
          this.push(null);
        }, 30);
      },
    });
    let emittedMetadata = false;
    const metadataStream = new Readable({
      read() {
        if (emittedMetadata) return;
        emittedMetadata = true;
        this.push(metadataMessage("WordBoundary", 0, 5_000_000, "hello"));
        setTimeout(() => this.destroy(), 0);
      },
    });
    const provider = new EdgeTTSProvider({
      client: fakeClient({ toStream: vi.fn().mockReturnValue({ audioStream, metadataStream }) }),
    });

    const result = await provider.synthesize({ text: "hello", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx);

    expect(result.audio).toEqual(Buffer.from("audio"));
    expect(result.words).toEqual([{ text: "hello", start: 0, end: 0.5 }]);
  });

  it("ignores SentenceBoundary metadata entries when deriving words", async () => {
    const provider = new EdgeTTSProvider({
      client: fakeClient({
        audioChunks: [Buffer.from("a")],
        metadataChunks: [
          metadataMessage("SentenceBoundary", 0, 10_000_000, "hello world"),
          metadataMessage("WordBoundary", 0, 5_000_000, "hello"),
        ],
      }),
    });

    const result = await provider.synthesize({ text: "hello world", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx);

    expect(result.words).toEqual([{ text: "hello", start: 0, end: 0.5 }]);
  });

  it("falls back to an even-split word estimate when metadataStream is null", async () => {
    const audio = Buffer.alloc(6000); // 6000 bytes * 8 / 48000 bps = 1s
    const provider = new EdgeTTSProvider({
      client: fakeClient({ audioChunks: [audio], metadataChunks: null }),
    });

    const result = await provider.synthesize({ text: "hello world", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx);

    expect(result.durationSec).toBe(1);
    expect(result.words).toEqual([
      { text: "hello", start: 0, end: 0.5 },
      { text: "world", start: 0.5, end: 1 },
    ]);
  });

  it("falls back to an even-split word estimate when the metadata stream yields no boundaries", async () => {
    const audio = Buffer.alloc(6000);
    const provider = new EdgeTTSProvider({
      client: fakeClient({ audioChunks: [audio], metadataChunks: [] }),
    });

    const result = await provider.synthesize({ text: "hello world", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx);

    expect(result.words).toHaveLength(2);
    expect(result.durationSec).toBe(1);
  });

  it("throws PROVIDER_UNAVAILABLE when setMetadata rejects", async () => {
    const provider = new EdgeTTSProvider({
      client: fakeClient({ setMetadata: vi.fn().mockRejectedValue(new Error("connection refused")) }),
    });

    await expect(
      provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("throws PROVIDER_UNAVAILABLE when the audio stream errors, never the raw stream error", async () => {
    const erroringStream = new Readable({
      read() {
        this.destroy(new Error("socket closed"));
      },
    });
    const provider = new EdgeTTSProvider({
      client: fakeClient({ toStream: vi.fn().mockReturnValue({ audioStream: erroringStream, metadataStream: null }) }),
    });

    await expect(
      provider.synthesize({ text: "hi", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" }, ctx),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });
});
