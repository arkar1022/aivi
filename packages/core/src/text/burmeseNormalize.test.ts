import { ZawgyiConverter } from "myanmar-tools";
import { describe, expect, it } from "vitest";
import { normalizeBurmeseText } from "./burmeseNormalize";

const converter = new ZawgyiConverter();

describe("normalizeBurmeseText - Zawgyi detection/conversion", () => {
  // Real Zawgyi sentences (state counsellor's office press release,
  // 26-July-2018), taken from myanmar-tools' own `mmgov_zawgyi_src.txt`
  // test corpus, with no digits/emoji/pause punctuation so the only
  // transform in play is the Zawgyi->Unicode conversion itself.
  it("detects Zawgyi and converts to the same Unicode myanmar-tools itself produces", () => {
    const zawgyiText =
      "ႏိုင္ငံေတာ္၏အတုိင္ပင္ခံပုဂၢိဳလ္ ေဒၚေအာင္ဆန္းစုၾကည္သည္ ယေန႔နံနက္ပိုင္းတြင္ ကရင္ျပည္နယ္ ဘားအံၿမိဳ႕ရွိ";

    const { normalized, wasZawgyi } = normalizeBurmeseText(zawgyiText);

    expect(wasZawgyi).toBe(true);
    expect(normalized).toBe(converter.zawgyiToUnicode(zawgyiText));
  });

  it("does not flag already-Unicode Burmese text as Zawgyi", () => {
    const unicodeText = "မြန်မာနိုင်ငံသည် အရှေ့တောင်အာရှတွင် တည်ရှိသည်";

    const { normalized, wasZawgyi } = normalizeBurmeseText(unicodeText);

    expect(wasZawgyi).toBe(false);
    expect(normalized).toBe(unicodeText);
  });

  // Task 7 audit: a line mixing a real Zawgyi-encoded segment with
  // already-Unicode text in the SAME string (not a pure-Zawgyi or
  // pure-Unicode case) -- plausible when a user pastes freshly-typed
  // Unicode text onto the end of an older Zawgyi field. `myanmar-tools`'
  // detector/converter operate on the WHOLE string, with no concept of a
  // partial/mixed-encoding run, so this is a genuine, found limitation:
  // the whole string is detected as Zawgyi (the Zawgyi segment dominates
  // the probability), and `zawgyiToUnicode` is then applied to the ENTIRE
  // string, corrupting the already-correct Unicode segment by
  // re-interpreting its bytes as Zawgyi. This test pins the function's
  // actual (not idealized) current behaviour so a future change to this
  // is deliberate, not accidental -- see the task 7 decision brief for why
  // this was not fixed here (no per-segment Zawgyi algorithm is specified,
  // and chunking strategy is a product decision, not a narrow bug fix).
  it("documents a known limitation: a Zawgyi segment mixed with Unicode text corrupts the Unicode part", () => {
    const zawgyiSeg =
      "ႏိုင္ငံေတာ္၏အတုိင္ပင္ခံပုဂၢိဳလ္ ေဒၚေအာင္ဆန္းစုၾကည္သည္";
    const unicodeSeg = "မြန်မာနိုင်ငံသည် အရှေ့တောင်အာရှတွင် တည်ရှိသည်";
    const mixed = `${zawgyiSeg} ${unicodeSeg}`;

    const { normalized, wasZawgyi } = normalizeBurmeseText(mixed);

    // Whole-string detection flags it Zawgyi (the Zawgyi segment
    // dominates the probability estimate).
    expect(wasZawgyi).toBe(true);
    // The real Zawgyi segment converts correctly...
    expect(normalized.startsWith(converter.zawgyiToUnicode(zawgyiSeg))).toBe(true);
    // ...but the already-Unicode segment is NOT preserved verbatim -- it
    // gets run through the Zawgyi->Unicode converter too and comes out
    // corrupted. This assertion is the known-limitation pin: it fails
    // (proving the bug is fixed) the day whole-string, single-pass
    // conversion is replaced with a segment-aware one.
    expect(normalized.endsWith(unicodeSeg)).toBe(false);
  });
});

describe("normalizeBurmeseText - mixed Burmese/English VO lines", () => {
  // ARCHITECTURE.md §14's edge-case checklist names "Mixed Burmese/English
  // VO lines (TTS reads English words badly -> normalise or
  // transliterate)" as a case needing handling. This function currently
  // does nothing with embedded English words or ASCII-letter runs: no
  // abbreviation expansion (despite §6.2 also naming "spell out common
  // English abbreviations" -- no such table or logic exists anywhere in
  // this file) and no transliteration. English words pass through
  // untouched. This test pins that actual (gap) behaviour rather than
  // inventing a transliteration/abbreviation scheme with no spec for
  // which abbreviations or what transliteration rule to use -- flagged in
  // the task 7 decision brief as a real, unresolved spec gap, not
  // silently fixed with a guessed heuristic.
  it("passes embedded English words through unchanged (no transliteration/abbreviation expansion exists)", () => {
    const { normalized, wasZawgyi } = normalizeBurmeseText("ကျွန်တော် Zoom meeting တက်ရမယ်။");

    expect(wasZawgyi).toBe(false);
    expect(normalized).toBe("ကျွန်တော် Zoom meeting တက်ရမယ်[[pause:long]]");
  });
});

describe("normalizeBurmeseText - digit/number-word conversion", () => {
  const cases: Array<[string, string]> = [
    ["0", "သုည"],
    ["1", "တစ်"],
    ["9", "ကိုး"],
    ["26", "နှစ် ခြောက်"], // digit-by-digit place-value rendering, not "twenty-six"
    ["၂၆", "နှစ် ခြောက်"], // Myanmar-digit input renders identically to ASCII-digit input
  ];

  it.each(cases)("renders digit run %j as %j", (input, expected) => {
    expect(normalizeBurmeseText(input).normalized).toBe(expected);
  });

  it("renders digits inline within surrounding text", () => {
    const { normalized } = normalizeBurmeseText("ကား 3 စီး");
    expect(normalized).toBe("ကား သုံး စီး");
  });

  // Task 7 audit: a longer, realistic sentence mixing a 4-digit year
  // (date) and a 3-digit currency amount in one line, per §6.2's
  // "Convert digits/dates/currency to Burmese words". Each digit run is
  // still spelled out digit-by-digit (documented, non-cardinal
  // simplification -- see digitsToWords' own comment); this fixture
  // confirms that behaviour holds correctly across MULTIPLE separate
  // digit runs in a single longer sentence, not just one isolated run.
  it("renders a sentence with a year, a day-of-month, and a currency amount as Burmese digit words", () => {
    const { normalized } = normalizeBurmeseText(
      "၂၀၂၄ ခုနှစ် ဇန်နဝါရီလ ၁ ရက်နေ့တွင် ကျပ် ၅၀၀ ကျသင့်မည်။"
    );

    expect(normalized).toBe(
      "နှစ် သုည နှစ် လေး ခုနှစ် ဇန်နဝါရီလ တစ် ရက်နေ့တွင် ကျပ် ငါး သုည သုည ကျသင့်မည်[[pause:long]]"
    );
  });
});

describe("normalizeBurmeseText - emoji stripping", () => {
  // Bug fix: these two expected values predate `mapPauseMarkers` gaining a
  // whitespace-collapse + trim pass (added alongside its own literal-
  // "(pause)"-cue stripping, so removing a cue mid-sentence doesn't leave
  // an awkward double space) -- a real, deliberate pipeline change, not a
  // bug, that these two hardcoded strings were never updated to match.
  it("strips a simple emoji codepoint", () => {
    expect(normalizeBurmeseText("မင်္ဂလာပါ 😀").normalized).toBe("မင်္ဂလာပါ");
  });

  it("strips a ZWJ emoji sequence (family) with no residual joiner", () => {
    const { normalized } = normalizeBurmeseText("ပျော်ရွှင်ပါစေ 👨‍👩‍👧‍👦 ပါ");
    expect(normalized).toBe("ပျော်ရွှင်ပါစေ ပါ");
    expect(normalized).not.toMatch(/‍/u);
  });
});

describe("normalizeBurmeseText - pause-marker mapping", () => {
  it("maps the sentence-final pause (။) to [[pause:long]]", () => {
    expect(normalizeBurmeseText("ဟုတ်ကဲ့။").normalized).toBe("ဟုတ်ကဲ့[[pause:long]]");
  });

  it("maps the short pause (၊) to [[pause:short]]", () => {
    expect(normalizeBurmeseText("တစ်၊ နှစ်၊ သုံး။").normalized).toBe(
      "တစ်[[pause:short]] နှစ်[[pause:short]] သုံး[[pause:long]]"
    );
  });
});
