import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { WebSocket } from "ws";
import type { ProviderContext, TTSProvider } from "../types";
import { ProviderError } from "../ProviderError";

const WS_URL = "wss://api.meta.ai/v1/voice/realtime";
const MODEL = "muse-realtime-voice-1.0";
const RESPONSE_TIMEOUT_MS = 20_000;

// Muse Realtime Voice's own output format (confirmed live by Task 2's spike,
// .rolepod/evidence/spikes/museRealtimeVoiceSpike.mjs): PCM16 mono @ 24kHz,
// delivered as base64 `response.output_audio.delta` frames.
const PCM_SAMPLE_RATE_HZ = 24_000;
const PCM_BYTES_PER_SAMPLE = 2; // 16-bit
const PCM_CHANNELS = 1;

export interface MuseVoiceResult {
  /** Raw PCM16 mono @ 24kHz, concatenated from every audio delta frame. */
  audioPcm: Buffer;
  /** The server's own transcript of what it spoke (verbatim-matches the input script per Task 2's spike). */
  transcript: string;
}

/**
 * The slice of the Muse Realtime Voice WebSocket protocol this adapter
 * depends on, injectable via the constructor's `client` option so
 * MuseVoiceProvider.test.ts can prove the request/response mapping against a
 * hand-built fake -- never a real network call. `realClient()` below is the
 * only caller that ever opens a real `wss://` connection.
 */
export interface MuseVoiceClient {
  speak(instructionText: string): Promise<MuseVoiceResult>;
}

/**
 * Builds the real `MuseVoiceClient`: opens one WebSocket session per call,
 * authenticates, drives the model with a single developer instruction (no
 * live human audio turn -- Task 2's spike confirmed this is text-drivable),
 * and collects the audio + transcript from `response.done`.
 *
 * Protocol, per Task 2's spike (task-02.md's Handoff) and its corrected
 * finding against dev.meta.ai's own (outdated) docs:
 * - First frame: `{"model":"muse-realtime-voice-1.0","authorization":{"access_token":"<key>"}}`
 *   -- no `Bearer` prefix. Wait for `session.created` before sending anything else.
 * - Then `conversation.item.create` with `item.type: "instruction"` (NOT the
 *   docs' own `type: "message"`, which the live server rejects), `role:
 *   "developer"`, content `[{type:"input_text", text:"..."}]`, followed by
 *   `response.create`.
 * - Output: `response.output_audio.delta` (base64 PCM16 @ 24kHz),
 *   `response.output_audio_transcript.done` (the server's own transcript),
 *   `response.done` (terminal success), `error`/`safety_violation` (terminal
 *   failure).
 */
function realClient(apiKey: string, log: ProviderContext["log"]): MuseVoiceClient {
  return {
    speak(instructionText) {
      return new Promise<MuseVoiceResult>((resolve, reject) => {
        const audioChunks: string[] = [];
        let transcript = "";
        let settled = false;

        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          fn();
        };

        const timeout = setTimeout(() => {
          settle(() => {
            try {
              ws.close();
            } catch {
              // best-effort close; the timeout rejection below is what matters
            }
            reject(new ProviderError("PROVIDER_UNAVAILABLE", "Muse voice session timed out waiting for a response"));
          });
        }, RESPONSE_TIMEOUT_MS);

        let ws: WebSocket;
        try {
          ws = new WebSocket(WS_URL);
        } catch {
          clearTimeout(timeout);
          reject(new ProviderError("PROVIDER_UNAVAILABLE", "Could not open Muse voice WebSocket"));
          return;
        }

        ws.addEventListener("open", () => {
          ws.send(JSON.stringify({ model: MODEL, authorization: { access_token: apiKey } }));
        });

        ws.addEventListener("message", (ev) => {
          let evt: { type?: string; message?: Record<string, unknown>; [key: string]: unknown };
          try {
            evt = JSON.parse(ev.data as string);
          } catch {
            return;
          }
          const type = evt.type;

          if (type === "session.created") {
            ws.send(
              JSON.stringify({
                event_id: randomUUID(),
                type: "conversation.item.create",
                message: {
                  type: "conversation.item.create",
                  item: {
                    type: "instruction",
                    role: "developer",
                    content: [{ type: "input_text", text: instructionText }],
                  },
                },
              }),
            );
            ws.send(
              JSON.stringify({
                event_id: randomUUID(),
                type: "response.create",
                message: { type: "response.create" },
              }),
            );
            return;
          }

          if (type === "response.output_audio.delta") {
            const audioB64 = (evt.message?.delta as string | undefined) ?? (evt.delta as string | undefined);
            if (audioB64) audioChunks.push(audioB64);
            return;
          }

          if (type === "response.output_audio_transcript.done") {
            transcript = (evt.message?.transcript as string | undefined) ?? (evt.transcript as string | undefined) ?? transcript;
            return;
          }

          if (type === "response.done") {
            settle(() => {
              ws.close();
              if (audioChunks.length === 0) {
                reject(new ProviderError("OUTPUT_INVALID", "Muse voice response contained no audio"));
                return;
              }
              resolve({ audioPcm: Buffer.concat(audioChunks.map((b64) => Buffer.from(b64, "base64"))), transcript });
            });
            return;
          }

          if (type === "safety_violation") {
            settle(() => {
              ws.close();
              reject(new ProviderError("SAFETY_BLOCKED", "Muse voice rejected the request as a safety violation"));
            });
            return;
          }

          if (type === "error") {
            settle(() => {
              ws.close();
              const detail = JSON.stringify(evt.message ?? evt);
              const lower = detail.toLowerCase();
              log.error("Muse voice session returned an error", { detail });
              if (
                lower.includes("unauthorized") ||
                (lower.includes("invalid") && lower.includes("token")) ||
                lower.includes("401") ||
                lower.includes("403")
              ) {
                reject(new ProviderError("AUTH_INVALID", "Muse voice request was rejected (invalid credential)"));
              } else {
                reject(new ProviderError("PROVIDER_UNAVAILABLE", "Muse voice session returned an error"));
              }
            });
          }
        });

        ws.addEventListener("error", () => {
          settle(() => {
            try {
              ws.close();
            } catch {
              // best-effort close; the rejection below is what matters
            }
            reject(new ProviderError("PROVIDER_UNAVAILABLE", "Muse voice WebSocket connection failed"));
          });
        });

        ws.addEventListener("close", (ev) => {
          settle(() =>
            reject(
              new ProviderError(
                "PROVIDER_UNAVAILABLE",
                `Muse voice connection closed before a usable response (code=${(ev as { code?: number }).code})`,
              ),
            ),
          );
        });
      });
    },
  };
}

function pcmDurationSec(pcm: Buffer): number {
  return pcm.length / (PCM_SAMPLE_RATE_HZ * PCM_BYTES_PER_SAMPLE * PCM_CHANNELS);
}

/** Wraps raw PCM16 mono samples in a standard 44-byte WAV header (same shape MyanmarTTSProvider's own Space output uses, adapted to Muse's 24kHz rate). */
function pcmToWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = PCM_SAMPLE_RATE_HZ * PCM_CHANNELS * PCM_BYTES_PER_SAMPLE;
  const blockAlign = PCM_CHANNELS * PCM_BYTES_PER_SAMPLE;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // fmt chunk size (PCM)
  header.writeUInt16LE(1, 20); // audio format: PCM
  header.writeUInt16LE(PCM_CHANNELS, 22);
  header.writeUInt32LE(PCM_SAMPLE_RATE_HZ, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(PCM_BYTES_PER_SAMPLE * 8, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Transcodes a WAV buffer to MP3 via ffmpeg, matching `MyanmarTTSProvider`'s
 * own `wavToMp3` -- `ttsFitCheck.ts`'s pipeline always stores the
 * synthesized take as MP3 regardless of engine, so Muse's native PCM/WAV
 * output needs the same transcode step edge-tts's MP3-native output skips.
 */
async function wavToMp3(wav: Buffer): Promise<Buffer> {
  const dir = join(tmpdir(), `storyreel-muse-voice-${randomUUID()}`);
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
      throw new ProviderError("OUTPUT_INVALID", `Muse voice WAV-to-MP3 transcode failed: ${message}`);
    });
    return await readFile(outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Real `TTSProvider` for Muse Realtime Voice (spec §4's one shared
 * `meta_muse` `ProviderCredential`, project-selected via `Project.ttsEngine
 * === "muse"`; `ttsProviders.ts` keeps edge-tts as this provider's own
 * fallback on any real failure, same pattern as `MyanmarTTSProvider`).
 *
 * Built on Task 2's spike finding (task-02.md): the Realtime Voice session
 * is text-drivable with one `conversation.item.create` developer
 * instruction + `response.create` -- no live human audio turn, no WebRTC.
 *
 * Neither `req.voice` nor `req.ratePercent` is applied: the protocol exposes
 * no voice-selection or speech-rate parameter (only the fixed
 * `muse-realtime-voice-1.0` model) -- same documented trade-off
 * `MyanmarTTSProvider` already makes for `ratePercent`. `words` is an
 * even-split estimate over the decoded audio duration against `req.text`
 * (not the server's own transcript): Task 2's spike found the two
 * byte-identical for a real Burmese script, and `req.text` is guaranteed to
 * match what `ttsFitCheck.ts`'s caller expects back.
 */
export class MuseVoiceProvider implements TTSProvider {
  id = "muse";
  private apiKey: string;
  private injectedClient?: MuseVoiceClient;

  constructor(opts: { apiKey: string; client?: MuseVoiceClient }) {
    this.apiKey = opts.apiKey;
    this.injectedClient = opts.client;
  }

  async synthesize(
    req: Parameters<TTSProvider["synthesize"]>[0],
    ctx: ProviderContext,
  ): ReturnType<TTSProvider["synthesize"]> {
    // Verified working phrasing from Task 2's spike -- the project's own
    // use case is Burmese voiceover narration, so "in Burmese" is kept
    // verbatim rather than generalized to an unverified wording.
    const instructionText = `Say exactly this, word for word, in Burmese, with no additions: "${req.text}"`;
    // Built lazily (not in the constructor) so the real client can carry
    // this call's own `ctx.log` -- only `realClient()` ever opens a real
    // socket; `MuseVoiceProvider.test.ts` always injects `opts.client`, so
    // this branch never runs under test.
    const client = this.injectedClient ?? realClient(this.apiKey, ctx.log);

    let result: MuseVoiceResult;
    try {
      result = await client.speak(instructionText);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Muse voice request failed");
    }

    if (result.audioPcm.length === 0) {
      throw new ProviderError("OUTPUT_INVALID", "Muse voice response contained no audio");
    }

    const durationSec = pcmDurationSec(result.audioPcm);
    const plainWords = req.text.split(/\s+/).filter(Boolean);
    const step = durationSec / Math.max(1, plainWords.length);
    const words = plainWords.map((text, i) => ({ text, start: i * step, end: (i + 1) * step }));

    const wav = pcmToWav(result.audioPcm);
    const audio = req.format === "wav" ? wav : await wavToMp3(wav);

    return { audio, durationSec, words };
  }
}
