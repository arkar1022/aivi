import { describe, expect, it } from "vitest";
import { PRICING, estimateProject } from "./pricing";

describe("estimateProject", () => {
  it("matches ARCHITECTURE.md §13's formula for a known scene/character count", () => {
    // sceneCount=4, characterCount=2:
    // costUsd = 4 * (0.07 + 0.075) + 2 * 0.07 + 0.03 = 0.58 + 0.14 + 0.03 = 0.75
    // timeSeconds = ceil(4 / 4) * 60 + 4 * 20 = 60 + 80 = 140
    const result = estimateProject({ sceneCount: 4, characterCount: 2 });
    expect(result.costUsd).toBeCloseTo(0.75, 10);
    expect(result.timeSeconds).toBe(140);
  });

  it("rounds up partial video-slot batches (scenes not an exact multiple of the slot count)", () => {
    // sceneCount=5, characterCount=0:
    // costUsd = 5 * 0.145 + 0 + 0.03 = 0.725 + 0.03 = 0.755
    // timeSeconds = ceil(5 / 4) * 60 + 5 * 20 = 2 * 60 + 100 = 220
    const result = estimateProject({ sceneCount: 5, characterCount: 0 });
    expect(result.costUsd).toBeCloseTo(0.755, 10);
    expect(result.timeSeconds).toBe(220);
  });

  it("is always positive for a non-zero scene count, even with zero characters", () => {
    const result = estimateProject({ sceneCount: 1, characterCount: 0 });
    expect(result.costUsd).toBeGreaterThan(0);
    expect(result.timeSeconds).toBeGreaterThan(0);
  });

  it("exposes the §13 unit prices used above (midpoint video clip price, per its own placeholder note)", () => {
    expect(PRICING.sceneImageUsd).toBe(0.07);
    expect(PRICING.videoClipUsd).toBe(0.075);
    expect(PRICING.characterImageUsd).toBe(0.07);
    expect(PRICING.llmPerProjectUsd).toBe(0.03);
  });
});
