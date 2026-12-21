import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildSceneBatchSchema } from "@storyreel/core";
import { normalizeSceneBatch } from "./normalizeSceneBatch";

const scene = {
  index: 1,
  act: 1,
  duration_sec: 12,
  sub_clips: [{ order: 1, duration_sec: 12, image_source: "scene_image", image_prompt: "Redundant scene prompt", motion_prompt: "Gentle pan", camera: "pan_left" }],
  characters: [],
  speaker_slug: null,
  objects: [],
  setting_slug: null,
  voiceover: "ရွှေငှက်က မိသားစုဆီ ပြန်လာပါတယ်",
  image_prompt: "A golden swan lands near a cottage.",
  shot_type: "wide",
  mood: "warm",
  sfx_hint: null,
  on_screen_text: null,
  continuity_note: null,
};

describe("normalizeSceneBatch", () => {
  const schema = buildSceneBatchSchema({ fromIndex: 1, toIndex: 1, knownCharacterSlugs: [], languageCode: "my-MM" });

  it("splits an oversized real-provider subclip and clears redundant shared-image prompts", () => {
    const parsed = z.preprocess((value) => normalizeSceneBatch(value, "my-MM"), schema).parse({ scenes: [scene] });
    expect(parsed.scenes[0]?.sub_clips.map((clip) => clip.duration_sec)).toEqual([4, 4, 4]);
    expect(parsed.scenes[0]?.sub_clips.map((clip) => clip.order)).toEqual([1, 2, 3]);
    expect(parsed.scenes[0]?.sub_clips.every((clip) => clip.image_prompt === null)).toBe(true);
    expect(parsed.scenes[0]?.voiceover).toBe("ရွှေငှက်က မိသားစုဆီ ပြန်လာပါတယ်။");
    expect(scene.sub_clips).toHaveLength(1);
  });

  it("leaves semantic errors for the validator and repair call", () => {
    const invalid = { ...scene, sub_clips: [{ ...scene.sub_clips[0], image_source: "fresh", image_prompt: null }] };
    const parsed = z.preprocess((value) => normalizeSceneBatch(value, "my-MM"), schema).safeParse({ scenes: [invalid] });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues.some((issue) => issue.path.includes("image_source"))).toBe(true);
  });
});
