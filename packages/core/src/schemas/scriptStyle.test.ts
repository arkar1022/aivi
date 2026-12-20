import { describe, expect, it } from "vitest";
import { SCRIPT_STYLE_PRESETS, scriptStyleSchema, getScriptStyle, buildScriptStylePromptSnapshot } from "./scriptStyle";

describe("scriptStyle presets", () => {
  it("has 10 entries with the 10th being mixed", () => {
    expect(SCRIPT_STYLE_PRESETS).toHaveLength(10);
    expect(SCRIPT_STYLE_PRESETS[9].id).toBe("mixed");
  });

  it("accepts mixed in scriptStyleSchema", () => {
    expect(scriptStyleSchema.parse("mixed")).toBe("mixed");
  });

  it("resolves the mixed preset's label", () => {
    expect(getScriptStyle("mixed").label).toBe("Mixed narration & dialogue");
  });

  it("builds a prompt snapshot for mixed including the Burmese register block", () => {
    const snapshot = buildScriptStylePromptSnapshot("mixed", "my-MM");
    expect(snapshot).toContain("NARRATION STYLE: Mixed narration & dialogue");
    expect(snapshot).toContain("BURMESE SPOKEN REGISTER");
  });
});
