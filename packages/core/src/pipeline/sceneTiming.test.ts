import { describe, expect, it } from "vitest";
import { sceneCountFor, voMaxUnitsFor } from "./sceneTiming";

describe("scene timing", () => {
  it("uses eight seconds as the target scene average", () => {
    expect(sceneCountFor(1)).toBe(1);
    expect(sceneCountFor(8)).toBe(1);
    expect(sceneCountFor(9)).toBe(2);
    expect(sceneCountFor(60)).toBe(8);
  });
  it("scales the VO unit budget at 2.8 syllables per second", () => {
    expect(voMaxUnitsFor(5)).toBe(14);
    expect(voMaxUnitsFor(10)).toBe(28);
    expect(voMaxUnitsFor(20)).toBe(56);
  });
});
