/**
 * Swaps `normalizeBurmeseText`'s pause-marker tokens (`../text/
 * burmeseNormalize.ts`'s `[[pause:long]]` / `[[pause:short]]`, standing in
 * for `။`/`၊`) for real SSML `<break>` tags, once per TTS adapter, AFTER
 * that adapter has XML-escaped the rest of the text. Doing it after
 * escaping is load-bearing: escaping runs first so a literal `<`/`>`
 * typed into actual voiceover text can never forge SSML, and this function
 * never touches anything escaping already produced -- only its own two
 * marker tokens, chosen in `burmeseNormalize.ts` precisely because they
 * contain no XML-special characters for escaping to mangle.
 *
 * Durations: Azure Neural TTS's own documented SSML `<break>` reference
 * (the Microsoft Cognitive Services Speech SDK ssmlbreak reference, which
 * both AzureTTSProvider and the Edge "read aloud" service EdgeTTSProvider
 * talks to via the same underlying Azure Neural voice engine implement
 * identically) has no built-in "sentence" vs "comma" pause preset --
 * callers pick an explicit `time`. 500ms / 250ms are this adapter's own
 * choice: roughly the gap a human narrator leaves at a full stop vs a
 * comma, short enough not to drag a ~5-second scene's narration pacing.
 */
const SENTENCE_PAUSE_MARKER = "[[pause:long]]";
const SHORT_PAUSE_MARKER = "[[pause:short]]";
const SENTENCE_BREAK_SSML = '<break time="500ms"/>';
const SHORT_BREAK_SSML = '<break time="250ms"/>';

/** Call on text that has already been XML-escaped for the target SSML document. */
export function insertSsmlBreaks(escapedText: string): string {
  return escapedText.split(SENTENCE_PAUSE_MARKER).join(SENTENCE_BREAK_SSML).split(SHORT_PAUSE_MARKER).join(SHORT_BREAK_SSML);
}
