import { describe, expect, it } from "vitest";
import { assetSchema } from "./asset";

const validAsset = {
  id: "asset_1",
  projectId: "proj_1",
  kind: "SCENE_IMAGE",
  source: "GENERATED",
  storageKey: "projects/proj_1/scenes/001/image.png",
  mime: "image/png",
  inputHash: "a".repeat(64),
  params: { model: "gemini-3.1-flash-image", seed: 42 },
  version: 1,
  createdAt: new Date(),
};

describe("assetSchema", () => {
  it("round-trips a valid asset", () => {
    const parsed = assetSchema.parse(validAsset);
    expect(parsed.kind).toBe("SCENE_IMAGE");
    expect(parsed.params).toEqual({ model: "gemini-3.1-flash-image", seed: 42 });
  });

  it("rejects an asset missing a required field (inputHash)", () => {
    const { inputHash: _inputHash, ...missingInputHash } = validAsset;
    expect(() => assetSchema.parse(missingInputHash)).toThrow();
  });

  it("parses an OBJECT_IMAGE asset with objectId", () => {
    const parsed = assetSchema.parse({ ...validAsset, kind: "OBJECT_IMAGE", objectId: "obj_1" });
    expect(parsed.kind).toBe("OBJECT_IMAGE");
    expect(parsed.objectId).toBe("obj_1");
  });
});
