import { describe, expect, it } from "vitest";
import { buildVoFitterSystemPrompt, voFitSchema } from "./voFit";

describe("voFitSchema", () => {
  it("round-trips a valid vo_fit payload", () => {
    const parsed = voFitSchema.parse({ voiceover: "A shorter line." });
    expect(parsed).toEqual({ voiceover: "A shorter line." });
  });

  it("rejects an extra property (additionalProperties: false)", () => {
    expect(() =>
      voFitSchema.parse({ voiceover: "A shorter line.", extra: "nope" }),
    ).toThrow();
  });
});

describe("buildVoFitterSystemPrompt", () => {
  it("returns the AGENT_PROMPTS.md §4 system prompt verbatim", () => {
    expect(buildVoFitterSystemPrompt()).toBe(
      "You shorten one line of narration so it can be spoken within a time limit,\n" +
        "keeping its meaning, tone and story role. Language: {language_name}, Unicode.\n" +
        "Rules: keep names; keep the key event; remove filler and secondary clauses;\n" +
        "spoken style; no emojis; numbers as words. Return JSON only.",
    );
  });
});
