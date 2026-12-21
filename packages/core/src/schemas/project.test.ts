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

  // `projectSchema` (the persisted-row shape) stays permissive by design --
  // see docs/rolepod/specs/form-simplification-2026-12-20.md's Rejected
  // approaches: "Speech rate: bounds on projectSchema itself. Rejected
  // because projectSchema is also the persisted-row shape, and tightening
  // it could fail parsing of existing rows." The language/speechRate
  // bounds live on createProjectInputSchema only -- see
  // languageVoice.test.ts (catalog/bounds shape) and
  // apps/web/src/app/api/projects/route.test.ts (API-level rejection).
  it("accepts a language outside the catalog and a speechRate outside -20..20 (persisted-row shape stays permissive)", () => {
    const parsed = projectSchema.parse({ ...validProject, language: "fr-FR", speechRate: 21 });
    expect(parsed.language).toBe("fr-FR");
    expect(parsed.speechRate).toBe(21);
  });

  it("accepts \"muse\" for imageProvider, ttsEngine, and motionProvider", () => {
    const parsed = projectSchema.parse({
      ...validProject,
      imageProvider: "muse",
      ttsEngine: "muse",
      motionProvider: "muse",
    });
    expect(parsed.imageProvider).toBe("muse");
    expect(parsed.ttsEngine).toBe("muse");
    expect(parsed.motionProvider).toBe("muse");
  });

  it("defaults motionProvider to \"auto\" when omitted", () => {
    const parsed = projectSchema.parse(validProject);
    expect(parsed.motionProvider).toBe("auto");
  });
});
