import { describe, expect, it } from "vitest";
import { buildStoryPlanSchema, storyPlanCharacterSchema } from "./storyPlan";

function validCharacter(overrides: Partial<ReturnType<typeof baseCharacter>> = {}) {
  return { ...baseCharacter(), ...overrides };
}

function baseCharacter() {
  return {
    slug: "c1",
    name: "Min",
    name_en: "Min",
    role: "protagonist" as const,
    description: "A brave village boy.",
    personality: "Curious and kind.",
    visual_anchor: "red headband, 15 words",
    image_prompt: "young boy, traditional longyi, friendly smile",
    reference_image_ids: ["ref_1"],
    voice_hint: "young, energetic male voice",
  };
}

function validPlan() {
  return {
    title: "ရွာလေးရဲ့ ပုံပြင်",
    title_en: "The Village Tale",
    logline: "A boy saves his village.",
    synopsis: "A longer synopsis of the story.",
    style_block: "2D storybook watercolor, soft pastel colors, warm lighting.",
    characters: [validCharacter()],
    settings: [{ slug: "s1", name: "Village square", description_en: "a quiet village square at dawn" }],
    acts: [
      { act: 1, title: "Setup", summary: "Intro", scene_start: 1, scene_end: 6 },
      { act: 2, title: "Resolution", summary: "Ending", scene_start: 7, scene_end: 12 },
    ],
  };
}

describe("storyPlanSchema", () => {
  it("round-trips a valid story plan", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const parsed = schema.parse(validPlan());
    expect(parsed.characters[0]?.slug).toBe("c1");
    expect(parsed.acts).toHaveLength(2);
  });

  it("parses an individual character against storyPlanCharacterSchema", () => {
    expect(storyPlanCharacterSchema.parse(baseCharacter()).slug).toBe("c1");
  });

  it("rejects more than 10 characters", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    const slugs = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c9"];
    plan.characters = slugs.map((slug) => validCharacter({ slug }));
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects a non-unique character slug", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.characters = [validCharacter({ slug: "c1" }), validCharacter({ slug: "c1" })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects a character slug not matching ^c([1-9]|10)$", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.characters = [validCharacter({ slug: "c11" })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects acts that are not contiguous 1..scene_count", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.acts = [
      { act: 1, title: "Setup", summary: "Intro", scene_start: 1, scene_end: 5 },
      { act: 2, title: "Resolution", summary: "Ending", scene_start: 7, scene_end: 12 }, // gap at scene 6
    ];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects a reference_image_ids entry not in the supplied set", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.characters = [validCharacter({ reference_image_ids: ["ref_unknown"] })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects an empty image_prompt", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.characters = [validCharacter({ image_prompt: "" })];
    expect(() => schema.parse(plan)).toThrow();
  });
});
