import { describe, expect, it } from "vitest";
import { referenceImageSchema } from "./referenceImage";

const validReferenceImage = {
  id: "ref_1",
  projectId: "proj_1",
  storageKey: "refs/ref_1.png",
  tag: "CHARACTER",
  characterId: "char_1",
  width: 512,
  height: 512,
};

describe("referenceImageSchema", () => {
  it("round-trips a valid reference image", () => {
    const parsed = referenceImageSchema.parse(validReferenceImage);
    expect(parsed.tag).toBe("CHARACTER");
    expect(parsed.consentRealPerson).toBe(false); // default applied
  });

  it("rejects a reference image missing a required field (storageKey)", () => {
    const { storageKey: _storageKey, ...missingStorageKey } = validReferenceImage;
    expect(() => referenceImageSchema.parse(missingStorageKey)).toThrow();
  });
});
