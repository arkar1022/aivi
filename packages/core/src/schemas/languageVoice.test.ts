import { describe, expect, it } from "vitest";
import { LANGUAGE_CATALOG, languageCodeSchema, speechRateSchema } from "./languageVoice";

describe("LANGUAGE_CATALOG", () => {
  it("has exactly one default voice per language", () => {
    for (const [code, entry] of Object.entries(LANGUAGE_CATALOG)) {
      const defaults = entry.voices.filter((voice) => voice.default === true);
      expect(defaults, `language ${code} should have exactly one default voice`).toHaveLength(1);
    }
  });
});

describe("languageCodeSchema", () => {
  it("accepts my-MM and en-US", () => {
    expect(languageCodeSchema.parse("my-MM")).toBe("my-MM");
    expect(languageCodeSchema.parse("en-US")).toBe("en-US");
  });

  it("rejects an unknown language code", () => {
    expect(() => languageCodeSchema.parse("fr-FR")).toThrow();
  });
});

describe("speechRateSchema", () => {
  it("accepts -20, 0, and 20", () => {
    expect(speechRateSchema.parse(-20)).toBe(-20);
    expect(speechRateSchema.parse(0)).toBe(0);
    expect(speechRateSchema.parse(20)).toBe(20);
  });

  it("rejects -21, 21, and a non-integer", () => {
    expect(() => speechRateSchema.parse(-21)).toThrow();
    expect(() => speechRateSchema.parse(21)).toThrow();
    expect(() => speechRateSchema.parse(2.5)).toThrow();
  });
});
