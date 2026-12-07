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
