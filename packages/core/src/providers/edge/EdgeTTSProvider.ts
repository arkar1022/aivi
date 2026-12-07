import type { Readable } from "node:stream";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import type { ProviderContext, TTSProvider } from "../types";
import { ProviderError } from "../ProviderError";

const TICKS_PER_SEC = 10_000_000; // the package's own unit (100-nanosecond ticks, same as Azure's)
// AUDIO_24KHZ_48KBITRATE_MONO_MP3's own constant bitrate, used only as a last-resort
// duration estimate when no word-boundary metadata came back.
const MP3_BITRATE_BPS = 48_000;

interface EdgeWordBoundaryData {
  Offset: number;
  Duration: number;
  text?: { Text?: string };
}

/**
 * The slice of `msedge-tts`'s `MsEdgeTTS` this adapter depends on, injectable
 * via the constructor's `client` option so EdgeTTSProvider.test.ts can prove
 * request shape and the metadata-stream/fallback paths against a hand-built
 * fake -- never a real network call. `MsEdgeTTS` itself structurally
 * satisfies this (its own methods have these signatures).
 */
export interface EdgeSpeechClient {
  setMetadata(
    voiceName: string,
    outputFormat: OUTPUT_FORMAT,
    metadataOptions?: { wordBoundaryEnabled?: boolean },
  ): Promise<void>;
  toStream(input: string, options?: { rate?: string }): { audioStream: Readable; metadataStream: Readable | null };
}

function escapeSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function collectStream(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", (err) => reject(err));
  });
}

/**
 * Each `data` event on the metadata stream is one complete JSON message
 * (msedge-tts's own README: `{"Metadata":[{"Type":"WordBoundary","Data":{
 * "Offset":...,"Duration":...,"text":{"Text":"..."}}}]}`) -- collected and
 * parsed per-chunk, never concatenated first (concatenating two complete
 * JSON messages would produce invalid JSON). A malformed chunk is skipped,
 * never fails the whole stream; a stream `error` resolves with whatever
 * boundaries were collected so far, falling back to the even-split estimate.
 */
function collectWordBoundaries(stream: Readable): Promise<EdgeWordBoundaryData[]> {
  return new Promise((resolve) => {
    const events: EdgeWordBoundaryData[] = [];
    stream.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      try {
        const parsed: unknown = JSON.parse(buf.toString("utf8"));
        const metadata = (parsed as { Metadata?: unknown[] })?.Metadata;
        if (Array.isArray(metadata)) {
          for (const entry of metadata) {
            const e = entry as { Type?: string; Data?: EdgeWordBoundaryData };
            if (e?.Type === "WordBoundary" && e.Data) events.push(e.Data);
          }
        }
      } catch {
        // malformed metadata chunk -- ignore, never blocks audio delivery
      }
    });
    stream.on("end", () => resolve(events));
    stream.on("error", () => resolve(events));
  });
}

function estimateDurationSec(audio: Buffer): number {
  return Math.max(1, (audio.length * 8) / MP3_BITRATE_BPS);
}

/**
 * Real `TTSProvider` for edge-tts (§8.3's "edge-tts" -- second/last-resort
 * rung of the audio fallback ladder; unofficial and free, ARCHITECTURE §1,
 * so it needs no `ProviderCredential` row and takes no `apiKey`).
 * `synthesize()` requests word-boundary metadata from the package's own
 * stream API and derives `words` from it when present; the package's own
 * README documents the exact `{Offset, Duration, text.Text}` shape used
 * here (ticks, same 100-nanosecond unit Azure's SDK uses). When the
 * metadata stream is absent or yields no boundaries (a transient service
 * quirk, not every call), falls back to an even-split estimate over a
 * byte-length-based duration guess -- same style as MockTTSProvider.
 */
export class EdgeTTSProvider implements TTSProvider {
  id = "edge";
  private client: EdgeSpeechClient;

  constructor(opts: { client?: EdgeSpeechClient } = {}) {
    this.client = opts.client ?? new MsEdgeTTS();
  }

  async synthesize(
    req: Parameters<TTSProvider["synthesize"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<TTSProvider["synthesize"]> {
    const rate = `${req.ratePercent >= 0 ? "+" : ""}${req.ratePercent}%`;
    const text = escapeSsml(req.text);

    try {
      await this.client.setMetadata(req.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
        wordBoundaryEnabled: true,
      });
    } catch {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "edge-tts connection failed");
    }

    let audioStream: Readable;
    let metadataStream: Readable | null;
    try {
      ({ audioStream, metadataStream } = this.client.toStream(text, { rate }));
    } catch {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "edge-tts synthesis request failed");
    }

    let audio: Buffer;
    try {
      audio = await collectStream(audioStream);
    } catch {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "edge-tts audio stream failed");
    }

    const boundaries = metadataStream ? await collectWordBoundaries(metadataStream) : [];
    if (boundaries.length > 0) {
      const words = boundaries.map((b) => ({
        text: b.text?.Text ?? "",
        start: b.Offset / TICKS_PER_SEC,
        end: (b.Offset + b.Duration) / TICKS_PER_SEC,
      }));
      const durationSec = words[words.length - 1]?.end ?? estimateDurationSec(audio);
      return { audio, durationSec, words };
    }

    // Fallback: no usable word-boundary metadata this call -- even-split
    // estimate (documented above), never a failure.
    const durationSec = estimateDurationSec(audio);
    const plainWords = req.text.split(/\s+/).filter(Boolean);
    const step = durationSec / Math.max(1, plainWords.length);
    return {
      audio,
      durationSec,
      words: plainWords.map((wordText, i) => ({ text: wordText, start: i * step, end: (i + 1) * step })),
    };
  }
}
