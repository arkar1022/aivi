// ARCHITECTURE.md §6.2 "Text normalisation (Burmese)":
// - Detect and convert Zawgyi -> Unicode before anything else (many Myanmar
//   users still type Zawgyi; TTS and fonts expect Unicode). Use a Zawgyi
//   detector (`myanmar-tools`' `ZawgyiDetector`) + converter
//   (`myanmar-tools`' `ZawgyiConverter`).
// - Convert digits/dates/currency to Burmese words; spell out common
//   English abbreviations; strip emojis; map `။` -> sentence pause,
//   `၊` -> short pause.
// - Keep the original text for subtitles; send the normalised text to TTS.
//
// This function is the TTS-input side only: callers keep the caller's
// original (un-normalised) text for subtitles, per §6.2's own instruction.
//
// `myanmar-tools` ships no type declarations and no `@types/myanmar-tools`
// package exists (confirmed via `npm view @types/myanmar-tools` -> 404).
// The ambient declaration lives in the sibling `myanmar-tools.d.ts`; the
// triple-slash reference below is load-bearing, not decorative -- a
// standalone ambient `.d.ts` is only picked up by a TypeScript program
// whose own `tsconfig.json#include` glob happens to reach it, and
// apps/worker's/apps/web's tsconfigs each `include` only their own `src`,
// so neither saw this sibling file and failed with "Could not find a
// declaration file for module 'myanmar-tools'" the moment either
// compilation pulled this file in transitively via `@storyreel/core`'s
// package root. A triple-slash reference is followed by every consumer's
// compilation that reaches *this* file through the import graph,
// regardless of that consumer's own `include` glob (unlike a `declare
// module` augmentation written directly in this file, which TypeScript
// rejects for an untyped module with no existing declaration to augment).
/// <reference path="../types/myanmar-tools.d.ts" />
import { ZawgyiConverter, ZawgyiDetector } from "myanmar-tools";

export interface BurmeseNormalizeResult {
  /** The normalised text, for TTS input only -- never for subtitles. */
  normalized: string;
  /** Whether the input was detected as Zawgyi (and so was converted). */
  wasZawgyi: boolean;
}

// myanmar-tools' own documented usage (README / ZawgyiDetector): treat
// anything with Zawgyi probability > 0.5 as Zawgyi.
const ZAWGYI_PROBABILITY_THRESHOLD = 0.5;

const detector = new ZawgyiDetector();
const converter = new ZawgyiConverter();

// Burmese digit words 0-9 (spoken names for a single digit).
const BURMESE_DIGIT_WORDS = [
  "သုည", // 0
  "တစ်", // 1
  "နှစ်", // 2
  "သုံး", // 3
  "လေး", // 4
  "ငါး", // 5
  "ခြောက်", // 6
  "ခုနှစ်", // 7
  "ရှစ်", // 8
  "ကိုး", // 9
];

const ASCII_DIGIT_START = 0x30; // '0'
const ASCII_DIGIT_END = 0x39; // '9'
const MYANMAR_DIGIT_START = 0x1040; // '၀'
const MYANMAR_DIGIT_END = 0x1049; // '၉'

function digitValue(digitChar: string): number {
  const codepoint = digitChar.codePointAt(0);
  if (codepoint === undefined) return 0;
  if (codepoint >= ASCII_DIGIT_START && codepoint <= ASCII_DIGIT_END) {
    return codepoint - ASCII_DIGIT_START;
  }
  return codepoint - MYANMAR_DIGIT_START;
}

// Simplification (documented, not a full date/currency-locale library):
// this is a basic place-value renderer that spells out each digit of a run
// individually (e.g. "26" -> "နှစ် ခြောက်", read digit-by-digit, the way
// Burmese speakers commonly read phone numbers, IDs and most bare numerals
// aloud). It does NOT group digits into cardinal numbers ("twenty-six"
// style), and it does NOT special-case date formats (DD/MM/YYYY) or
// currency symbols/units -- ARCHITECTURE.md §6.2 asks for "digits/dates/
// currency to Burmese words" but names no grouping rule or currency-unit
// table, and a locale-aware cardinal/date/currency renderer is out of
// scope for this task (simplest viable: digit-by-digit covers TTS/VO-budget
// accuracy, which is this task's actual purpose per §6.1).
function digitsToWords(text: string): string {
  return text.replace(/[0-9၀-၉]+/gu, (run) =>
    Array.from(run)
      .map((digitChar) => BURMESE_DIGIT_WORDS[digitValue(digitChar)])
      .join(" ")
  );
}

// Emoji codepoint ranges + the variation-selector/ZWJ codepoints Unicode
// emoji sequences use. `\p{Extended_Pictographic}` (Unicode property
// escape, supported by the project's Node/TS target) covers the emoji
// codepoint ranges themselves; VS16 and ZWJ are added so multi-codepoint
// emoji sequences (flags, skin-tone modifiers, ZWJ sequences) are fully
// removed rather than leaving stray joiner/selector codepoints behind.
const EMOJI_REGEX = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;

function stripEmojis(text: string): string {
  return text.replace(EMOJI_REGEX, "");
}

// §6.2: map `။` (sentence-final pause) and `၊` (short/comma pause) to an
// explicit, parseable pause-marker token. Deliberately NOT angle-bracketed:
// every TTS adapter (EdgeTTSProvider, AzureTTSProvider's buildAzureSsml)
// XML-escapes its input text before building SSML, which would turn a
// `<break .../>` tag written here into literal escaped text the voice
// speaks aloud -- exactly the "model is speaking the tone indicator like
// pause, long pause" bug reported against the real edge-tts voice. Square
// brackets survive that escaping untouched, so each adapter can swap this
// marker for a real `<break time="..."/>` SSML tag AFTER escaping the rest
// of the text (see `insertSsmlBreaks` in `../providers/ssmlBreaks.ts`).
// Never sent to subtitles (callers keep the original text for that).
const SENTENCE_PAUSE = "။";
const SHORT_PAUSE = "၊";
const SENTENCE_PAUSE_MARKER = "[[pause:long]]";
const SHORT_PAUSE_MARKER = "[[pause:short]]";

function mapPauseMarkers(text: string): string {
  // Storyteller output occasionally leaks editorial cue labels into the
  // spoken line (for example, "(long pause)" or "[pause]"). Strip only
  // standalone cue annotations; retain ordinary sentences that discuss
  // pausing, since those are legitimate narration.
  const withoutCueAnnotations = text
    .replace(/[([{]\s*(?:(?:very|long|short|brief)\s+)?pause(?:\s*[:,-]\s*\d+(?:\.\d+)?\s*(?:s|sec|seconds|ms|milliseconds)?)?\s*[)\]}]/giu, " ")
    .replace(/(?:^|\s)(?:(?:very|long|short|brief)\s+)?pause\s*:\s*(?:long|short|\d+(?:\.\d+)?\s*(?:s|sec|seconds|ms|milliseconds)?)(?=\s|$|[,.;!?])/giu, " ");
  return withoutCueAnnotations
    .split(SENTENCE_PAUSE).join(SENTENCE_PAUSE_MARKER)
    .split(SHORT_PAUSE).join(SHORT_PAUSE_MARKER)
    .replace(/[ \t]{2,}/gu, " ")
    .trim();
}

/**
 * Normalises Burmese text for TTS input, per ARCHITECTURE.md §6.2:
 * detects and converts Zawgyi -> Unicode, spells out digits as Burmese
 * words, strips emoji codepoints, and maps `။`/`၊` to explicit pause
 * markers. The original (un-normalised) text is what callers must keep for
 * subtitles -- this function's output is for TTS only.
 */
export function normalizeBurmeseText(text: string): BurmeseNormalizeResult {
  const probability = detector.getZawgyiProbability(text);
  const wasZawgyi = probability > ZAWGYI_PROBABILITY_THRESHOLD;

  let working = wasZawgyi ? converter.zawgyiToUnicode(text) : text;
  working = digitsToWords(working);
  working = stripEmojis(working);
  working = mapPauseMarkers(working);

  return { normalized: working, wasZawgyi };
}
