import {
  CancellationDetails,
  CancellationErrorCode,
  ResultReason,
  SpeechConfig,
  SpeechSynthesisBoundaryType,
  SpeechSynthesisOutputFormat,
  SpeechSynthesizer,
} from "microsoft-cognitiveservices-speech-sdk";
import type { ProviderContext, TTSProvider } from "../types";
import { ProviderError } from "../ProviderError";
import { insertSsmlBreaks } from "../ssmlBreaks";

const TICKS_PER_SEC = 10_000_000; // the SDK's own unit (100-nanosecond ticks)

interface AzureWordBoundary {
  text: string;
  boundaryType: SpeechSynthesisBoundaryType;
  audioOffsetTicks: number;
  durationTicks: number;
}

interface AzureSynthesisResult {
  reason: ResultReason;
  audioData?: ArrayBuffer;
  audioDurationTicks?: number;
  wordBoundaries: AzureWordBoundary[];
  errorCode?: CancellationErrorCode;
  errorDetails?: string;
}

/**
 * The slice of `microsoft-cognitiveservices-speech-sdk` this adapter depends
 * on, injectable via the constructor's `client` option so
 * AzureTTSProvider.test.ts can prove SSML shape and error classification
 * against a hand-built fake -- never a real network call. The real SDK's
 * `SpeechSynthesizer` is callback-based (`speakSsmlAsync(ssml, cb, err)`);
 * `realClient()` below wraps it into this Promise-returning shape.
 */
export interface AzureSpeechClient {
  synthesizeSsml(ssml: string, format: "wav" | "mp3"): Promise<AzureSynthesisResult>;
}

function localeFromVoice(voice: string): string {
  const parts = voice.split("-");
  return parts.length >= 2 ? `${parts[0]}-${parts[1]}` : voice;
}

function escapeSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Builds the SSML §6.3's fit strategy drives `ratePercent` into: a single
 * `<voice>` wrapping a `<prosody rate="...">` around the (XML-escaped) text.
 * `xml:lang` is inferred from `voice`'s own `xx-XX-...` ShortName convention
 * (e.g. "en-US-AriaNeural" -> "en-US"), the same convention msedge-tts's own
 * `MetadataOptions.voiceLocale` doc describes.
 */
export function buildAzureSsml(voice: string, text: string, ratePercent: number): string {
  const locale = localeFromVoice(voice);
  const rate = `${ratePercent >= 0 ? "+" : ""}${ratePercent}%`;
  // insertSsmlBreaks runs AFTER escapeSsml(text) -- see its own doc
  // comment: it swaps normalizeBurmeseText's `[[pause:long]]`/
  // `[[pause:short]]` markers for real `<break>` tags that escaping has
  // not touched.
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeSsml(locale)}"><voice name="${escapeSsml(voice)}"><prosody rate="${rate}">${insertSsmlBreaks(escapeSsml(text))}</prosody></voice></speak>`;
}

/**
 * Maps the SDK's own `CancellationErrorCode` (the Node SDK's actual error
 * signal -- it does not surface raw HTTP status codes) to this project's
 * `ProviderError` codes, per ARCHITECTURE.md §8.2's classification table:
 * `AuthenticationFailure`/`Forbidden` (~401/403) -> `AUTH_INVALID`,
 * `TooManyRequests` (~429) -> `RATE_LIMITED`, `ServiceTimeout`/`ServiceError`/
 * `ConnectionFailure`/`RuntimeError` (~5xx/timeout) -> `PROVIDER_UNAVAILABLE`,
 * `BadRequestParameters` -> `BAD_INPUT`. Never passes the raw SDK error
 * details through (and never the apiKey used to construct the client).
 */
function classifyCancellation(errorCode: CancellationErrorCode | undefined): ProviderError {
  switch (errorCode) {
    case CancellationErrorCode.AuthenticationFailure:
    case CancellationErrorCode.Forbidden:
      return new ProviderError("AUTH_INVALID", "Azure TTS request was rejected (invalid credential)");
    case CancellationErrorCode.TooManyRequests:
      return new ProviderError("RATE_LIMITED", "Azure TTS request was rate-limited");
    case CancellationErrorCode.BadRequestParameters:
      return new ProviderError("BAD_INPUT", "Azure TTS request had invalid parameters");
    default:
      return new ProviderError("PROVIDER_UNAVAILABLE", "Azure TTS provider is unavailable");
  }
}

/**
 * Builds the real `AzureSpeechClient`, constructed fresh per call from
 * `apiKey`/`region` only. `apiKey` lives only in this closure -- it is never
 * stored on the returned object, logged, or placed in a thrown error.
 */
function realClient(apiKey: string, region: string): AzureSpeechClient {
  return {
    async synthesizeSsml(ssml, format) {
      const speechConfig = SpeechConfig.fromSubscription(apiKey, region);
      speechConfig.speechSynthesisOutputFormat =
        format === "wav"
          ? SpeechSynthesisOutputFormat.Riff24Khz16BitMonoPcm
          : SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;
      const synthesizer = new SpeechSynthesizer(speechConfig, null);
      const wordBoundaries: AzureWordBoundary[] = [];
      synthesizer.wordBoundary = (_sender, event) => {
        wordBoundaries.push({
          text: event.text,
          boundaryType: event.boundaryType,
          audioOffsetTicks: event.audioOffset,
          durationTicks: event.duration,
        });
      };
      try {
        return await new Promise<AzureSynthesisResult>((resolve, reject) => {
          synthesizer.speakSsmlAsync(
            ssml,
            (res) => {
              if (res.reason === ResultReason.Canceled) {
                const cancellation = CancellationDetails.fromResult(res);
                resolve({
                  reason: res.reason,
                  wordBoundaries,
                  errorCode: cancellation.ErrorCode,
                  errorDetails: cancellation.errorDetails,
                });
                return;
              }
              resolve({
                reason: res.reason,
                audioData: res.audioData,
                audioDurationTicks: res.audioDuration,
                wordBoundaries,
              });
            },
            (err) => reject(new Error(typeof err === "string" ? err : "Azure TTS synthesis failed")),
          );
        });
      } finally {
        synthesizer.close();
        speechConfig.close();
      }
    },
  };
}

/**
 * Real `TTSProvider` for Azure Cognitive Services Speech (§8.3's "Azure TTS"
 * -- first rung of the audio fallback ladder). Builds an SSML `<prosody
 * rate="...">` embedding `req.ratePercent`, calls the SDK's synthesis API,
 * extracts word-boundary events into `words`, classifies SDK errors per
 * §8.2. `apiKey` is passed only to the constructor and never stored,
 * logged, or placed in a thrown error -- same discipline as
 * GeminiImageProvider.
 */
export class AzureTTSProvider implements TTSProvider {
  id = "azure";
  private client: AzureSpeechClient;

  constructor(opts: { apiKey: string; region?: string; client?: AzureSpeechClient }) {
    const region = opts.region ?? process.env.AZURE_SPEECH_REGION ?? "";
    // `opts.client` is the unit-test seam; production always builds the real
    // SDK client here, from `opts.apiKey`/`region` only.
    this.client = opts.client ?? realClient(opts.apiKey, region);
  }

  async synthesize(
    req: Parameters<TTSProvider["synthesize"]>[0],
    _ctx: ProviderContext,
  ): ReturnType<TTSProvider["synthesize"]> {
    const ssml = buildAzureSsml(req.voice, req.text, req.ratePercent);

    let result: AzureSynthesisResult;
    try {
      result = await this.client.synthesizeSsml(ssml, req.format);
    } catch {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Azure TTS request failed");
    }

    if (result.reason === ResultReason.Canceled || !result.audioData) {
      throw classifyCancellation(result.errorCode);
    }

    const words = result.wordBoundaries
      .filter((b) => b.boundaryType === SpeechSynthesisBoundaryType.Word)
      .map((b) => ({
        text: b.text,
        start: b.audioOffsetTicks / TICKS_PER_SEC,
        end: (b.audioOffsetTicks + b.durationTicks) / TICKS_PER_SEC,
      }));

    const durationSec =
      result.audioDurationTicks != null
        ? result.audioDurationTicks / TICKS_PER_SEC
        : (words[words.length - 1]?.end ?? 0);

    return {
      audio: Buffer.from(result.audioData),
      durationSec,
      words,
    };
  }
}
