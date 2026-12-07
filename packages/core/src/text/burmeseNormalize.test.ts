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
});

describe("normalizeBurmeseText - emoji stripping", () => {
  it("strips a simple emoji codepoint", () => {
    expect(normalizeBurmeseText("မင်္ဂလာပါ 😀").normalized).toBe("မင်္ဂလာပါ ");
  });

  it("strips a ZWJ emoji sequence (family) with no residual joiner", () => {
    const { normalized } = normalizeBurmeseText("ပျော်ရွှင်ပါစေ 👨‍👩‍👧‍👦 ပါ");
    expect(normalized).toBe("ပျော်ရွှင်ပါစေ  ပါ");
    expect(normalized).not.toMatch(/‍/u);
  });
});

describe("normalizeBurmeseText - pause-marker mapping", () => {
  it("maps the sentence-final pause (။) to <pause:long>", () => {
    expect(normalizeBurmeseText("ဟုတ်ကဲ့။").normalized).toBe("ဟုတ်ကဲ့<pause:long>");
  });

  it("maps the short pause (၊) to <pause:short>", () => {
    expect(normalizeBurmeseText("တစ်၊ နှစ်၊ သုံး။").normalized).toBe(
      "တစ်<pause:short> နှစ်<pause:short> သုံး<pause:long>"
    );
  });
});
