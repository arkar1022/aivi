import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "./sceneScript";

const base = {
  fromIndex: 1,
  toIndex: 3,
  sceneCount: 3,
  sceneSeconds: 8,
  targetSeconds: 24,
  secondsUsedSoFar: 0,
  remainingSeconds: 24,
  remainingScenes: 3,
  languageName: "Burmese",
  languageCode: "my-MM",
  scriptStyle: "storytelling",
  voSyllablesPerSec: 4,
  voUnitName: "syllables",
};

describe("Burmese Storyteller scene prompt", () => {
  it("asks future projects for contextual, varied spoken endings without a fixed rotation", () => {
    const prompt = buildSystemPrompt({ ...base, storytellingV2: true });
    expect(prompt).toContain("human Burmese storyteller");
    expect(prompt).toContain("not a menu or quota");
    expect(prompt).toContain("တာပေါ့။");
    expect(prompt).toContain("never as the default for each scene");
    expect(prompt).not.toContain('avoid bare informal "တယ်" endings');
  });

  it("keeps the original prompt for projects created before the rollout", () => {
    const prompt = buildSystemPrompt({ ...base, storytellingV2: false });
    expect(prompt).toContain('avoid bare informal "တယ်" endings');
    expect(prompt).not.toContain("BURMESE SPOKEN STORYTELLING REGISTER");
  });

  it("does not change non-Storyteller or non-Burmese narration", () => {
    const documentary = buildSystemPrompt({ ...base, scriptStyle: "documentary", storytellingV2: true });
    const english = buildSystemPrompt({ ...base, languageCode: "en-US", languageName: "English", storytellingV2: true });
    expect(documentary).not.toContain("BURMESE SPOKEN STORYTELLING REGISTER");
    expect(english).not.toContain("BURMESE SPOKEN STORYTELLING REGISTER");
  });
});
