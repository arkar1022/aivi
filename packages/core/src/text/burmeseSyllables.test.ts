import { describe, expect, it } from "vitest";
import { VO_MAX_UNITS_PER_SCENE, countBurmeseSyllables, vo_unit_name } from "./burmeseSyllables";

// Expected counts per the task's cluster-start definition: a syllable
// cluster starts at a Myanmar-block consonant/independent vowel, and ends
// at combining medials/vowel signs/tone marks (which never start a new
// cluster on their own).
const cases: Array<[string, number]> = [
  ["", 0],
  ["hello", 0], // non-Myanmar text contributes 0
  ["123", 0],
  ["ရွာ", 1], // ya + wa-medial + aa-sign -> one cluster
  ["မြန်မာ", 3], // consonant starts: မ, န, မ
  ["ကျေးဇူးတင်ပါတယ်", 7],
  ["သူငယ်ချင်း", 5],
  ["ပန်းပွင့်", 4],
  ["တစ်ခါက ရွာလေးတစ်ရွာမှာ...", 10], // includes a space and ASCII ellipsis, neither counted
  ["၁၂၃", 0], // Myanmar digits are not syllable starts
  // Kinzi fix: "မင်္ဂလာပါ" (mingalarpa, "auspicious") is hand-verified as
  // 4 syllables -- min-ga-la-pa. The kinzi "င်္" (consonant + asat U+103A +
  // virama U+1039) stacks onto the following "ဂ" as ONE cluster; the
  // pre-fix counter counted it as a separate cluster start, overcounting
  // to 5 (docs/STATUS.md's Known gaps, now fixed).
  ["မင်္ဂလာပါ", 4],
  // Task 7 audit fixture (distinct conjunct pattern from kinzi): plain
  // consonant-stacking via a bare virama U+1039 with NO asat in between
  // (ဒ + virama + ဓ in "ဗုဒ္ဓ"), used in Pali/Sanskrit loanwords. Per the
  // Unicode Myanmar block description, the upper consonant (ဒ) is the
  // FINAL/coda of the preceding syllable ("ဗုဒ်"), and the lower,
  // subjoined consonant (ဓ) starts the NEXT syllable -- confirmed against
  // a dictionary IPA for ဗုဒ္ဓ: /boʊʔda̰/, two syllables. Expected: 2
  // (ဗု + ဒ္ဓ). This exposed a genuine, distinct overcount bug: before the
  // task 7 fix, the counter had no backward-looking case for a bare
  // virama (only forward-looking for kinzi's asat+virama), so BOTH ဒ and
  // ဓ fell through as separate cluster starts, giving 3 instead of 2.
  ["ဗုဒ္ဓ", 2],
  // Same stacked-conjunct pattern inside a longer, real compound word
  // ("Buddhism"): ဗု (1) + ဒ္ဓ (1, stacked coda+onset) + ဘာ (1) + သာ (1) = 4.
  ["ဗုဒ္ဓဘာသာ", 4],
];

describe("countBurmeseSyllables", () => {
  it.each(cases)("counts %j as %i syllables", (text, expected) => {
    expect(countBurmeseSyllables(text)).toBe(expected);
  });
});

describe("VO budget constants", () => {
  it("exports the ARCHITECTURE.md §6.1 documented defaults", () => {
    expect(VO_MAX_UNITS_PER_SCENE).toBe(14);
    expect(vo_unit_name).toBe("syllables");
  });
});
