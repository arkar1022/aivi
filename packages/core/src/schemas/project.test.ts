import { describe, expect, it } from "vitest";
import { projectSchema } from "./project";

const validProject = {
  id: "proj_1",
  userId: "user_1",
  title: "My Story",
  status: "DRAFT",
  layout: "LANDSCAPE",
  style: "2D cartoon",
  targetSeconds: 60,
  genre: "folk tale",
  audience: "kids",
  brief: "A tale about a village.",
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("projectSchema", () => {
  it("round-trips a valid project", () => {
    const parsed = projectSchema.parse(validProject);
    expect(parsed.title).toBe("My Story");
    expect(parsed.status).toBe("DRAFT");
    expect(parsed.language).toBe("my-MM"); // default applied
  });

  it("rejects a project missing a required field (brief)", () => {
    const { brief: _brief, ...missingBrief } = validProject;
    expect(() => projectSchema.parse(missingBrief)).toThrow();
  });
});
