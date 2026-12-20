import { describe, expect, it } from "vitest";
import { buildStoryPlanSchema, storyPlanCharacterSchema } from "./storyPlan";
import type { StoryPlanObject } from "./storyPlan";

function baseObject() {
  return {
    slug: "o1",
    name: "ရွှေနောက်ခံ",
    name_en: "Golden shrine",
    kind: "building" as const,
    description: "A small gilded shrine at the village edge.",
    visual_anchor: "Golden pagoda-style shrine with red pillars and bells, slightly weathered, consistent lighting.",
    image_prompt: "Object reference sheet of a small gilded village shrine, plain background, even lighting.",
    reference_image_ids: ["ref_1"],
  };
}

function validObject(overrides: Partial<ReturnType<typeof baseObject>> = {}) {
  return { ...baseObject(), ...overrides };
}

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
    objects: [] as StoryPlanObject[],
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

  it("round-trips a valid plan with 2 objects", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = [validObject({ slug: "o1" }), validObject({ slug: "o2", name_en: "Family boat" })];
    const parsed = schema.parse(plan);
    expect(parsed.objects).toHaveLength(2);
    expect(parsed.objects[0]?.slug).toBe("o1");
    expect(parsed.objects[1]?.slug).toBe("o2");
  });

  it("rejects more than 8 objects", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = ["o1", "o2", "o3", "o4", "o5", "o6", "o7", "o8", "o9"].map((slug) => validObject({ slug }));
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects an object slug not matching ^o[1-8]$", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = [validObject({ slug: "o9" })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects a non-unique object slug", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = [validObject({ slug: "o1" }), validObject({ slug: "o1" })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects an object reference_image_ids entry not in the supplied set", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = [validObject({ reference_image_ids: ["ref_unknown"] })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects an empty object image_prompt", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = [validObject({ image_prompt: "" })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects an empty object visual_anchor", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = [validObject({ visual_anchor: "" })];
    expect(() => schema.parse(plan)).toThrow();
  });

  it("rejects an object kind not in the enum", () => {
    const schema = buildStoryPlanSchema({ sceneCount: 12, referenceImageIds: ["ref_1"] });
    const plan = validPlan();
    plan.objects = [validObject({ kind: "animal" as never })];
    expect(() => schema.parse(plan)).toThrow();
  });
});
