import { describe, expect, it } from "vitest";
import { PRICING, estimateProject } from "./pricing";

describe("estimateProject", () => {
  // Bug fix: these three tests' expected numbers were pinned to an older
  // sceneImageUsd/characterImageUsd (0.07/0.07), stale since pricing.ts
  // moved to GPT-Image-2.5 Flare's real list price (0.04/0.03, documented
  // in that file's own comment) -- not a bug in the real pricing table,
  // which already cites its source; the tests just never followed.
  it("matches ARCHITECTURE.md §13's formula for a known scene/character count", () => {
    // sceneCount=4, characterCount=2:
    // costUsd = 4 * (0.04 + 0.075) + 2 * 0.03 + 0.03 = 0.46 + 0.06 + 0.03 = 0.55
    // timeSeconds = ceil(4 / 4) * 60 + 4 * 20 = 60 + 80 = 140
    const result = estimateProject({ sceneCount: 4, characterCount: 2 });
    expect(result.costUsd).toBeCloseTo(0.55, 10);
    expect(result.timeSeconds).toBe(140);
  });

  it("rounds up partial video-slot batches (scenes not an exact multiple of the slot count)", () => {
    // sceneCount=5, characterCount=0:
    // costUsd = 5 * 0.115 + 0 + 0.03 = 0.575 + 0.03 = 0.605
    // timeSeconds = ceil(5 / 4) * 60 + 5 * 20 = 2 * 60 + 100 = 220
    const result = estimateProject({ sceneCount: 5, characterCount: 0 });
    expect(result.costUsd).toBeCloseTo(0.605, 10);
    expect(result.timeSeconds).toBe(220);
  });

  it("is always positive for a non-zero scene count, even with zero characters", () => {
    const result = estimateProject({ sceneCount: 1, characterCount: 0 });
    expect(result.costUsd).toBeGreaterThan(0);
    expect(result.timeSeconds).toBeGreaterThan(0);
  });

  it("exposes the §13 unit prices used above (midpoint video clip price, per its own placeholder note)", () => {
    expect(PRICING.sceneImageUsd).toBe(0.04);
    expect(PRICING.videoClipUsd).toBe(0.075);
    expect(PRICING.characterImageUsd).toBe(0.03);
    expect(PRICING.llmPerProjectUsd).toBe(0.03);
  });
});
