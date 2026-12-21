import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@gradio/client";
import ffmpeg from "fluent-ffmpeg";
import type { ProviderContext, TTSProvider } from "../types";
import { ProviderError } from "../ProviderError";

export const DEFAULT_MYANMAR_TTS_SPACE_ID = "freococo/MyanmarTTS";
const GENERATE_ENDPOINT = "/generate_speech";
// freococo/MyanmarTTS's own Quick Start defaults (confirmed live against the
// Space's /gradio_api/info schema): solver "dopri5" for quality, step 32.
// Halved here (16) as this project's own default -- real-time-ish latency
// for a 5-second scene line without a large quality drop, per the model
// card's own "step 8 (fastest)" / "step 32 (max quality)" guidance.
const DEFAULT_STEP = 16;
const DEFAULT_CFG = 4.0;
const DEFAULT_SOLVER = "dopri5";
const DEFAULT_TEMPERATURE = 0.8;

// Standard 44-byte PCM WAV header; the Space's own quickstart writes its
// output at 44.1kHz 16-bit mono (`sf.write(..., 44100)`), confirmed by
// inspecting a real downloaded sample while building this adapter.
const WAV_HEADER_BYTES = 44;
const SAMPLE_RATE_HZ = 44_100;
const BYTES_PER_SAMPLE = 2; // 16-bit
const CHANNELS = 1;

export interface MyanmarTTSResult {
  audio: Buffer;
}

export interface MyanmarTTSClient {
  predict(endpoint: string, data: Record<string, unknown>): Promise<MyanmarTTSResult>;
}

/**
 * Maps a thrown `@gradio/client` error to this project's normalised
 * `ProviderError` codes. Mirrors `HfSpaceVideoProvider.ts`'s own classifier
 * (same Gradio/ZeroGPU failure vocabulary: sleeping, paused, queue, quota),
 * since this Space runs on the same ZeroGPU infrastructure.
 */
function classifySdkError(err: unknown): ProviderError {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  if (lower.includes("quota")) {
    return new ProviderError("QUOTA_EXHAUSTED", "MyanmarTTS Space's ZeroGPU quota was exceeded");
  }
  if (lower.includes("unauthorized") || lower.includes("invalid token") || lower.includes("401") || lower.includes("403")) {
    return new ProviderError("AUTH_INVALID", "MyanmarTTS Space request was rejected (invalid credential)");
  }
  if (lower.includes("sleeping") || lower.includes("paused") || lower.includes("runtime error") || lower.includes("queue")) {
    return new ProviderError("PROVIDER_UNAVAILABLE", "MyanmarTTS Space is unavailable (sleeping, paused or a runtime error)");
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "MyanmarTTS request failed");
}

/**
 * Builds the real `MyanmarTTSClient`. Deliberately connects with NO
 * `hf_token`: this Space is called anonymously (the project's own 7
 * HF-account pool is reserved for motion-clip generation, per the user's
 * own research review -- sharing it here would compete with video jobs for
 * the same ZeroGPU minutes). Anonymous ZeroGPU quota is small (confirmed in
 * project research as roughly 2 GPU-minutes/day), so this is a genuinely
 * limited free option, not a replacement for edge-tts's unlimited quota --
 * that's exactly why `ttsProviders.ts` keeps edge-tts as this provider's
 * fallback, never the other way round.
 */
function realClient(): MyanmarTTSClient {
  let connected: Promise<Client> | undefined;
  function connection(): Promise<Client> {
    connected ??= Client.connect(DEFAULT_MYANMAR_TTS_SPACE_ID);
    return connected;
  }

  return {
    async predict(endpoint, data) {
      const client = await connection();
      const result = await client.predict(endpoint, data);
      const [file] = result.data as [{ url?: string } | string];
      const url = typeof file === "string" ? file : file?.url;
      if (!url) {
        throw new ProviderError("OUTPUT_INVALID", "MyanmarTTS response contained no audio URL");
      }
      const res = await fetch(url);
      if (!res.ok) {
        throw new ProviderError("OUTPUT_INVALID", "MyanmarTTS audio file download failed");
      }
      return { audio: Buffer.from(await res.arrayBuffer()) };
    },
  };
}

function wavDurationSec(wav: Buffer): number {
  const sampleBytes = Math.max(0, wav.length - WAV_HEADER_BYTES);
  return sampleBytes / (SAMPLE_RATE_HZ * BYTES_PER_SAMPLE * CHANNELS);
}

/**
 * The rest of the TTS pipeline (`ttsFitCheck.ts`'s own `TTS_FORMAT`/
 * `TTS_MIME` constants) always stores the synthesized take as MP3,
 * regardless of which engine produced it -- `EdgeTTSProvider` already
 * returns MP3 bytes unconditionally the same way. This Space always
 * returns WAV, so transcode here rather than silently storing WAV bytes
 * under an `audio/mpeg` label (which would fail to decode in the browser
 * `<audio>` tag and in ffmpeg's own muxing step later in the pipeline).
 */
async function wavToMp3(wav: Buffer): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-mmtts-${randomUUID()}`);
  const inputPath = join(dir, "input.wav");
  const outputPath = join(dir, "output.mp3");
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(inputPath, wav);
    await new Promise<void>((resolve, reject) => {
      ffmpeg(inputPath)
        .audioCodec("libmp3lame")
        .audioBitrate("48k")
        .on("error", (err: Error) => reject(err))
        .on("end", () => resolve())
        .save(outputPath);
    }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      throw new ProviderError("OUTPUT_INVALID", `MyanmarTTS WAV-to-MP3 transcode failed: ${message}`);
    });
    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Real `TTSProvider` for freococo/MyanmarTTS (a Burmese-specific StableTTS
 * + Vocos model, CC0 -- no usage restriction, unlike the non-commercial
 * F5-Myanmar-TTS alternative), served from its public Hugging Face Space.
 * A project-level choice, not a silent swap for edge-tts: `ttsProviders.ts`
 * only puts this ahead of edge-tts when `Project.ttsEngine ===
 * "myanmar_tts"`; edge-tts stays the default and this provider's own
 * fallback on any real failure (quota, Space asleep, etc).
 *
 * This Space has no word-boundary metadata (unlike edge-tts's own
 * WordBoundary events) -- `words` is an even-split estimate over the
 * decoded WAV duration, the same fallback shape `EdgeTTSProvider`/
 * `MockTTSProvider` already use when no real timing exists.
 *
 * `ratePercent` is not applied: the Space exposes no speech-rate parameter
 * (only generation quality knobs -- step/cfg/solver/temperature), so a
 * scene that needs a rate-up fit adjustment won't get one from this
 * provider. Accepted here as a quality/feature trade-off for a purpose-
 * built Burmese voice; `ttsFitCheck.ts`'s text-shortening fit strategy
 * still applies regardless of which engine is selected.
 */
export class MyanmarTTSProvider implements TTSProvider {
  id = "myanmar_tts";
  private client: MyanmarTTSClient;

  constructor(opts: { client?: MyanmarTTSClient } = {}) {
    this.client = opts.client ?? realClient();
  }

  async synthesize(
    req: Parameters<TTSProvider["synthesize"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<TTSProvider["synthesize"]> {
    let result: MyanmarTTSResult;
    try {
      result = await this.client.predict(GENERATE_ENDPOINT, {
        text: req.text,
        ref_audio: null,
        step: DEFAULT_STEP,
        cfg: DEFAULT_CFG,
        solver: DEFAULT_SOLVER,
        temperature: DEFAULT_TEMPERATURE,
      });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw classifySdkError(err);
    }

    if (result.audio.length <= WAV_HEADER_BYTES) {
      throw new ProviderError("OUTPUT_INVALID", "MyanmarTTS response contained an empty audio file");
    }

    const durationSec = wavDurationSec(result.audio);
    const mp3 = await wavToMp3(result.audio);
    const plainWords = req.text.split(/\s+/).filter(Boolean);
    const step = durationSec / Math.max(1, plainWords.length);
    return {
      audio: mp3,
      durationSec,
      words: plainWords.map((text, i) => ({ text, start: i * step, end: (i + 1) * step })),
    };
  }
}
