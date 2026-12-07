// ARCHITECTURE.md §6.1 "Scene budget": the LLM gets a per-scene VO budget
// measured, for Burmese, in syllables -- "count syllable clusters with a
// Myanmar syllable-break regex". AGENT_PROMPTS.md §3 names the default:
// "at most {vo_max_units} {vo_unit_name}" where vo_unit_name is "Burmese
// syllables" and the starting default is 14 per 5-second scene.
//
// A Myanmar syllable cluster is a consonant or independent vowel (the
// cluster's start), optionally followed by combining medials, dependent
// vowel signs, anusvara/visarga, and tone marks. This counts cluster
// starts -- i.e. characters in the Myanmar Unicode block (U+1000-U+109F)
// that are NOT themselves a combining mark (medial, vowel sign, tone mark,
// asat, or a standalone diacritic such as virama) -- each start marks one
// syllable. Digits, punctuation (`၊`/`။`) and non-Myanmar characters are not
// counted as syllables.

// Combining/modifier codepoints within U+1000-U+109F that never start a new
// syllable cluster on their own: medials (103B-103E), dependent vowel signs
// (102B-1035, excluding the two independent vowels at 1029/102A), asat
// (103A), virama/killer (1039-103A region handled above), anusvara/visarga
// (1036-1037), tone marks (1037-1038), and other combining marks
// (1032-1038, 103A, 103D-103E, 1058-1059, 1071-1074, 1082, 1085-1086).
const COMBINING_CODEPOINTS = new Set<number>([
  0x102b, 0x102c, 0x102d, 0x102e, 0x102f, 0x1030, 0x1031, 0x1032, 0x1033, 0x1034, 0x1035, 0x1036,
  0x1037, 0x1038, 0x1039, 0x103a, 0x103b, 0x103c, 0x103d, 0x103e, 0x1058, 0x1059, 0x105e, 0x105f,
  0x1060, 0x1071, 0x1072, 0x1073, 0x1074, 0x1082, 0x1085, 0x1086,
]);

// Myanmar digits (1040-1049) and punctuation are not syllable starts.
const NON_CLUSTER_START = new Set<number>([
  0x1040, 0x1041, 0x1042, 0x1043, 0x1044, 0x1045, 0x1046, 0x1047, 0x1048, 0x1049, 0x104a, 0x104b,
]);

const MYANMAR_BLOCK_START = 0x1000;
const MYANMAR_BLOCK_END = 0x109f;

// Kinzi (consonant + U+103A asat + U+1039 virama, e.g. the "င်္" in
// "မင်္ဂလာပါ") renders as a mark stacked over the FOLLOWING consonant, and
// is pronounced as part of that following consonant's syllable, not as a
// syllable of its own (fixed: the M2-era counter double-counted it --
// docs/STATUS.md's Known gaps, deferred to "alongside M4").
const KINZI_ASAT = 0x103a;
const KINZI_VIRAMA = 0x1039;

// Plain consonant stacking (consonant + U+1039 virama directly, with NO
// U+103A asat in between -- that combination is kinzi, handled above) is a
// DIFFERENT conjunct pattern: it subjoins the second consonant beneath the
// first within the same orthographic syllable, used mainly in Pali/Sanskrit
// loanwords (e.g. "ဗုဒ္ဓ" buddha, spelled ဗ-ု-ဒ-္-ဓ). Per the Unicode
// Myanmar block description, the consonant directly ABOVE the virama is the
// FINAL of the syllable that precedes it (ဒ closes "ဗုဒ်"), and the
// subjoined consonant BELOW the virama starts the NEXT syllable (ဓ opens
// the second syllable) -- confirmed against Unicode's own Myanmar block
// description and a dictionary IPA for ဗုဒ္ဓ (/boʊʔda̰/, two syllables).
// So the upper consonant must NOT be counted as its own cluster start (it
// is absorbed as a coda into the preceding syllable); the lower consonant
// after the virama is counted normally via the regular fall-through path --
// no special-casing needed for it.
//
// Before this fix, `isClusterStart`'s forward-looking kinzi check only
// matched `next1 === ASAT`, so a bare consonant+virama+consonant run (no
// asat) fell through to the normal per-character count, double-counting
// the upper consonant AND the lower one as two separate syllable starts
// (3 for "ဗုဒ္ဓ": ဗ, ဒ, ဓ) instead of 2 (ဗု, ဒ္ဓ) -- a distinct overcount
// bug from the kinzi one fixed earlier, caught by a stacked-conjunct
// fixture the kinzi-only test suite never exercised.
function isStackedConjunctCoda(chars: string[], index: number): boolean {
  const next1 = chars[index + 1]?.codePointAt(0);
  const next2 = chars[index + 2]?.codePointAt(0);
  return next1 === KINZI_VIRAMA && next2 !== undefined && isClusterStart(next2);
}

function isClusterStart(codepoint: number): boolean {
  if (codepoint < MYANMAR_BLOCK_START || codepoint > MYANMAR_BLOCK_END) return false;
  if (COMBINING_CODEPOINTS.has(codepoint)) return false;
  if (NON_CLUSTER_START.has(codepoint)) return false;
  return true;
}

/**
 * Counts Burmese syllable clusters in `text`: each Myanmar-block codepoint
 * that is not a combining mark, digit, or punctuation mark starts a new
 * syllable cluster -- except (a) a consonant that prefixes a kinzi (itself
 * immediately followed by asat U+103A + virama U+1039 + another
 * consonant), which is folded into the following consonant's cluster
 * rather than counted as its own, and (b) a consonant immediately
 * followed by a bare virama U+1039 + another consonant (plain stacking,
 * no asat -- e.g. the "ဒ္ဓ" in "ဗုဒ္ဓ"), which is folded into the
 * PRECEDING syllable as its coda rather than counted as a new start; the
 * subjoined consonant after the virama starts the next syllable normally.
 * Non-Myanmar text contributes 0.
 */
export function countBurmeseSyllables(text: string): number {
  const chars = Array.from(text);
  let count = 0;
  for (let i = 0; i < chars.length; i++) {
    const codepoint = chars[i]?.codePointAt(0);
    if (codepoint === undefined) continue;
    if (!isClusterStart(codepoint)) continue;

    const next1 = chars[i + 1]?.codePointAt(0);
    const next2 = chars[i + 2]?.codePointAt(0);
    const next3 = chars[i + 3]?.codePointAt(0);
    const isKinziPrefix =
      next1 === KINZI_ASAT && next2 === KINZI_VIRAMA && next3 !== undefined && isClusterStart(next3);
    if (isKinziPrefix) continue;
    if (isStackedConjunctCoda(chars, i)) continue;

    count += 1;
  }
  return count;
}

// ARCHITECTURE.md §6.1's own placeholder starting point for the per-scene VO
// budget ("start at ~14 syllables per 5s and adjust"). Calibrating this in
// week 1 is explicitly out of scope for this task; this ships the
// documented default, not a calibration tool.
export const VO_MAX_UNITS_PER_SCENE = 14;
export const vo_unit_name = "syllables";
