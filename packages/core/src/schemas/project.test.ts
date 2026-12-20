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

  it("rejects a language code outside the catalog", () => {
    expect(() => projectSchema.parse({ ...validProject, language: "fr-FR" })).toThrow();
  });

  it("accepts a speechRate within -20..20", () => {
    const parsed = projectSchema.parse({ ...validProject, speechRate: 20 });
    expect(parsed.speechRate).toBe(20);
  });

  it("rejects a speechRate outside -20..20", () => {
    expect(() => projectSchema.parse({ ...validProject, speechRate: 21 })).toThrow();
  });
});
