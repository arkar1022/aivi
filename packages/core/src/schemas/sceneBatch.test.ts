import { describe, expect, it } from "vitest";
import { buildSceneBatchSchema, sceneBatchSceneSchema } from "./sceneBatch";

function validScene(overrides: Partial<ReturnType<typeof baseScene>> = {}) {
  return { ...baseScene(), ...overrides };
}

function baseScene(index = 1) {
  return {
    index,
    act: 1,
    duration_sec: 5,
    characters: ["c1"],
    speaker_slug: null as string | null,
    objects: [] as string[],
    setting_slug: "s1",
    voiceover: "တစ်ခါက ရွာလေးတစ်ရွာမှာ...",
    image_prompt: "a quiet village at dawn, wide shot",
    motion_prompt: "slow pan left",
    camera: "static" as const,
    shot_type: "wide" as const,
    mood: "calm, hopeful",
    sfx_hint: "birdsong",
    on_screen_text: null,
    continuity_note: null,
  };
}

describe("sceneBatchSchema", () => {
  it("round-trips a valid scene batch", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 2, knownCharacterSlugs: ["c1"] });
    const parsed = schema.parse({ scenes: [validScene({ index: 1 }), validScene({ index: 2 })] });
    expect(parsed.scenes).toHaveLength(2);
    expect(parsed.scenes[0]?.index).toBe(1);
  });

  it("parses an individual scene against sceneBatchSceneSchema", () => {
    expect(sceneBatchSceneSchema.parse(baseScene()).index).toBe(1);
  });

  it("rejects indices that do not exactly match the requested from..to range", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 3, knownCharacterSlugs: ["c1"] });
    expect(() =>
      schema.parse({ scenes: [validScene({ index: 1 }), validScene({ index: 2 })] }),
    ).toThrow();
  });

  it("rejects duration_sec outside (0, 5]", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"] });
    expect(() => schema.parse({ scenes: [validScene({ duration_sec: 5.5 })] })).toThrow();
    expect(() => schema.parse({ scenes: [validScene({ duration_sec: 0 })] })).toThrow();
  });

  it("rejects a character slug not in the supplied set", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"] });
    expect(() => schema.parse({ scenes: [validScene({ characters: ["c99"] })] })).toThrow();
  });

  it("rejects an invalid shot_type", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"] });
    expect(() =>
      schema.parse({ scenes: [{ ...validScene(), shot_type: "ultra_wide" }] }),
    ).toThrow();
  });

  it("accepts a scene with speaker_slug: null", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"] });
    expect(() => schema.parse({ scenes: [validScene({ speaker_slug: null })] })).not.toThrow();
  });

  it("accepts a scene with a known speaker_slug", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"], scriptStyle: "mixed" });
    expect(() => schema.parse({ scenes: [validScene({ speaker_slug: "c1" })] })).not.toThrow();
  });

  it("rejects a speaker_slug not in the supplied set when scriptStyle is mixed", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"], scriptStyle: "mixed" });
    expect(() => schema.parse({ scenes: [validScene({ speaker_slug: "c99" })] })).toThrow();
  });

  it("does not validate speaker_slug when scriptStyle is not mixed", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"], scriptStyle: "conversation" });
    expect(() => schema.parse({ scenes: [validScene({ speaker_slug: "c99" })] })).not.toThrow();
  });

  it("rejects an object slug not in the supplied set", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"], knownObjectSlugs: ["o1"] });
    expect(() => schema.parse({ scenes: [validScene({ objects: ["o9"] })] })).toThrow();
  });

  it("accepts an object slug in the supplied set", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"], knownObjectSlugs: ["o1"] });
    expect(() => schema.parse({ scenes: [validScene({ objects: ["o1"] })] })).not.toThrow();
  });

  it("accepts objects: [] even with no knownObjectSlugs given", () => {
    const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: ["c1"] });
    expect(() => schema.parse({ scenes: [validScene({ objects: [] })] })).not.toThrow();
  });
});
