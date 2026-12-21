import { describe, expect, it } from "vitest";
import { SCRIPT_STYLE_PRESETS, scriptStyleSchema, getScriptStyle, buildScriptStylePromptSnapshot, usesStorytellingV2 } from "./scriptStyle";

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

  it("keeps older projects on the original register and enables spoken storytelling for future projects", () => {
    expect(usesStorytellingV2("2026-12-21T04:42:54.902Z")).toBe(false);
    expect(usesStorytellingV2("2026-12-22T00:00:00.000Z")).toBe(true);

    const oldSnapshot = buildScriptStylePromptSnapshot("storytelling", "my-MM", false);
    const newSnapshot = buildScriptStylePromptSnapshot("storytelling", "my-MM", true);
    expect(oldSnapshot).toContain("Avoid a bare informal “တယ်” ending");
    expect(newSnapshot).toContain("BURMESE SPOKEN STORYTELLING REGISTER");
    expect(newSnapshot).toContain("တာပေါ့။");
    expect(newSnapshot).toContain("These are examples, not a list to cycle through");
    expect(newSnapshot).not.toContain("Avoid a bare informal “တယ်” ending");
    expect(buildScriptStylePromptSnapshot("documentary", "my-MM", true)).toContain("BURMESE SPOKEN REGISTER");
  });
});
