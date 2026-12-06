import { describe, expect, it } from "vitest";
import { characterSchema } from "./character";

const validCharacter = {
  id: "char_1",
  projectId: "proj_1",
  slug: "c1",
  name: "Min",
  nameEn: "Min",
  role: "protagonist",
  description: "A brave village boy.",
  personality: "Curious and kind-hearted.",
  imagePrompt: "young boy, traditional longyi, friendly smile",
  visualAnchor: "red headband",
  voiceHint: "young, energetic male voice",
  referenceImageIds: ["ref_1"],
  order: 0,
};

describe("characterSchema", () => {
  it("round-trips a valid character", () => {
    const parsed = characterSchema.parse(validCharacter);
    expect(parsed.slug).toBe("c1");
    expect(parsed.nameEn).toBe("Min");
    expect(parsed.personality).toBe("Curious and kind-hearted.");
    expect(parsed.voiceHint).toBe("young, energetic male voice");
    expect(parsed.referenceImageIds).toEqual(["ref_1"]);
  });

  it("defaults referenceImageIds to an empty array when omitted", () => {
    const { referenceImageIds: _referenceImageIds, ...withoutRefs } = validCharacter;
    const parsed = characterSchema.parse(withoutRefs);
    expect(parsed.referenceImageIds).toEqual([]);
  });

  it("rejects a character missing a required field (imagePrompt)", () => {
    const { imagePrompt: _imagePrompt, ...missingImagePrompt } = validCharacter;
    expect(() => characterSchema.parse(missingImagePrompt)).toThrow();
  });

  it("rejects a character missing the new required field (nameEn)", () => {
    const { nameEn: _nameEn, ...missingNameEn } = validCharacter;
    expect(() => characterSchema.parse(missingNameEn)).toThrow();
  });

  it("accepts null for nameEn and personality, matching the nullable Prisma columns", () => {
    const parsed = characterSchema.parse({ ...validCharacter, nameEn: null, personality: null });
    expect(parsed.nameEn).toBeNull();
    expect(parsed.personality).toBeNull();
  });
});
