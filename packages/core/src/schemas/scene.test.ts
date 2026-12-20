import { describe, expect, it } from "vitest";
import { sceneSchema } from "./scene";

const validScene = {
  id: "scene_1",
  projectId: "proj_1",
  index: 0,
  act: 1,
  durationSec: 5,
  characterSlugs: ["c1"],
  setting: "a quiet village at dawn",
  settingSlug: "s1",
  voiceover: "တစ်ခါက ရွာလေးတစ်ရွာမှာ...",
  imagePrompt: "a quiet village at dawn, wide shot",
  motionPrompt: "slow pan left",
  shotType: "wide",
  mood: "calm, hopeful",
  sfxHint: "birdsong",
  continuityNote: "same longyi as previous scene",
  imageStatus: "PENDING",
  clipStatus: "PENDING",
  audioStatus: "PENDING",
};

describe("sceneSchema", () => {
  it("round-trips a valid scene", () => {
    const parsed = sceneSchema.parse(validScene);
    expect(parsed.index).toBe(0);
    expect(parsed.characterSlugs).toEqual(["c1"]);
    expect(parsed.act).toBe(1);
    expect(parsed.shotType).toBe("wide");
    expect(parsed.mood).toBe("calm, hopeful");
  });

  it("rejects a scene missing a required field (motionPrompt)", () => {
    const { motionPrompt: _motionPrompt, ...missingMotionPrompt } = validScene;
    expect(() => sceneSchema.parse(missingMotionPrompt)).toThrow();
  });

  it("rejects a scene missing the new required field (act)", () => {
    const { act: _act, ...missingAct } = validScene;
    expect(() => sceneSchema.parse(missingAct)).toThrow();
  });

  it("rejects a scene with an invalid shotType", () => {
    expect(() => sceneSchema.parse({ ...validScene, shotType: "ultra_wide" })).toThrow();
  });

  it("defaults objectSlugs to [] when absent", () => {
    const parsed = sceneSchema.parse(validScene);
    expect(parsed.objectSlugs).toEqual([]);
  });

  it("round-trips objectSlugs when present", () => {
    const parsed = sceneSchema.parse({ ...validScene, objectSlugs: ["o1"] });
    expect(parsed.objectSlugs).toEqual(["o1"]);
  });
});
