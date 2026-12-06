import { describe, expect, it } from "vitest";
import { sceneSchema } from "./scene";

const validScene = {
  id: "scene_1",
  projectId: "proj_1",
  index: 0,
  durationSec: 5,
  characterSlugs: ["c1"],
  setting: "a quiet village at dawn",
  voiceover: "တစ်ခါက ရွာလေးတစ်ရွာမှာ...",
  imagePrompt: "a quiet village at dawn, wide shot",
  motionPrompt: "slow pan left",
  imageStatus: "PENDING",
  clipStatus: "PENDING",
  audioStatus: "PENDING",
};

describe("sceneSchema", () => {
  it("round-trips a valid scene", () => {
    const parsed = sceneSchema.parse(validScene);
    expect(parsed.index).toBe(0);
    expect(parsed.characterSlugs).toEqual(["c1"]);
  });

  it("rejects a scene missing a required field (motionPrompt)", () => {
    const { motionPrompt: _motionPrompt, ...missingMotionPrompt } = validScene;
    expect(() => sceneSchema.parse(missingMotionPrompt)).toThrow();
  });
});
