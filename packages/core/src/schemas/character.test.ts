import { describe, expect, it } from "vitest";
import { characterSchema } from "./character";

const validCharacter = {
  id: "char_1",
  projectId: "proj_1",
  slug: "c1",
  name: "Min",
  role: "protagonist",
  description: "A brave village boy.",
  imagePrompt: "young boy, traditional longyi, friendly smile",
  visualAnchor: "red headband",
  order: 0,
};

describe("characterSchema", () => {
  it("round-trips a valid character", () => {
    const parsed = characterSchema.parse(validCharacter);
    expect(parsed.slug).toBe("c1");
  });

  it("rejects a character missing a required field (imagePrompt)", () => {
    const { imagePrompt: _imagePrompt, ...missingImagePrompt } = validCharacter;
    expect(() => characterSchema.parse(missingImagePrompt)).toThrow();
  });
});
