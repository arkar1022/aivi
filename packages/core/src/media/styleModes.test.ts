import { describe, expect, it } from "vitest";
import { styleModes } from "./styleModes";

describe("styleModes", () => {
  it("returns the REALISTIC baseline", () => {
    expect(styleModes.REALISTIC).toMatch(/photorealistic/i);
  });

  it("returns the CARTOON baseline", () => {
    expect(styleModes.CARTOON).toMatch(/cartoon/i);
  });

  it("gives the REALISTIC and CARTOON baselines distinct, non-empty text", () => {
    expect(styleModes.REALISTIC).not.toBe(styleModes.CARTOON);
    expect(styleModes.REALISTIC.length).toBeGreaterThan(0);
    expect(styleModes.CARTOON.length).toBeGreaterThan(0);
  });
});
