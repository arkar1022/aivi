import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { MockLLMProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { buildSystemPrompt, musicCueJsonSchema, processMusicCue } from "./musicCue";

/**
 * Pure check on the system prompt text: the spec's Non-goals forbid a
 * specific track/artist/URL -- the director-LLM only ever gets mood, genre
 * and placement instructions.
 */
describe("buildSystemPrompt", () => {
  it("never asks for a specific track, artist or URL", () => {
    const prompt = buildSystemPrompt();
    const lower = prompt.toLowerCase();
    // No request for a specific track/artist/url -- only the prohibition on them.
    expect(lower).not.toContain("provide a track");
    expect(lower).not.toContain("name a track");
    expect(lower).not.toContain("http://");
    expect(lower).not.toContain("https://");
    // Explicitly instructs the model away from naming a track/artist/url.
    expect(lower).toContain("never name a specific song");
    expect(lower).toContain("never a track title, artist name, album, or url");
    expect(lower).toContain("mood_genre");
    expect(lower).toContain("placement");
    expect(lower).toContain("loudness_intent");
  });
});

describe("musicCueJsonSchema", () => {
  it("rejects a cue that names a concrete track instead of a mood/genre", () => {
    // additionalProperties: false on the cue item -- a `track_url` field is invalid.
    const cueSchemaProps = (musicCueJsonSchema.properties.cues.items as { properties: Record<string, unknown> })
      .properties;
    expect(Object.keys(cueSchemaProps)).toEqual(["mood_genre", "placement", "loudness_intent"]);
  });
});

/**
 * `processMusicCue` against a real `Project` + `Scene[]` fixture (same
 * integration-style DB use as `storyPlan.test.ts`), with a `MockLLMProvider`
 * fixture asserting the returned cues match the `musicCueListSchema` shape.
 */
describe("processMusicCue", () => {
  const projectId = randomUUID();
  const userId = randomUUID();

  afterAll(async () => {
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("returns a validated cue list matching the schema", async () => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Test project",
        status: "STORY_READY",
        layout: "LANDSCAPE",
        style: "2D storybook",
        targetSeconds: 16,
        genre: "adventure",
        audience: "kids",
        tone: "warm",
        brief: "A short adventure.",
      },
    });
    await prisma.scene.createMany({
      data: [
        {
          id: randomUUID(),
          projectId,
          index: 1,
          durationSec: 8,
          characterSlugs: [],
          setting: "a quiet village",
          voiceover: "Once upon a time...",
          imagePrompt: "a quiet village at dawn",
          motionPrompt: "slow pan",
          mood: "calm",
          imageStatus: "SUCCEEDED",
          clipStatus: "SUCCEEDED",
          audioStatus: "SUCCEEDED",
        },
        {
          id: randomUUID(),
          projectId,
          index: 2,
          durationSec: 8,
          characterSlugs: [],
          setting: "a stormy sea",
          voiceover: "...and then the storm came.",
          imagePrompt: "a stormy sea at night",
          motionPrompt: "fast cut",
          mood: "tense",
          imageStatus: "SUCCEEDED",
          clipStatus: "SUCCEEDED",
          audioStatus: "SUCCEEDED",
        },
      ],
    });

    const llm = new MockLLMProvider();
    llm.queueResult({
      cues: [
        { mood_genre: "gentle acoustic folk", placement: "whole_piece", loudness_intent: "background" },
      ],
    });

    const result = await processMusicCue({ jobId: randomUUID(), projectId }, { prisma, llm });

    expect(result.cues.length).toBeGreaterThan(0);
    for (const cue of result.cues) {
      expect(typeof cue.mood_genre).toBe("string");
      expect(["background", "prominent"]).toContain(cue.loudness_intent);
      if (cue.placement !== "whole_piece") {
        expect(typeof cue.placement.start_sec).toBe("number");
        expect(typeof cue.placement.end_sec).toBe("number");
      }
    }
  });
});
