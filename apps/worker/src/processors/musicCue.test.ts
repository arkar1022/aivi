import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { MockLLMProvider } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { buildSystemPrompt, musicCueJsonSchema, processMusicCue } from "./musicCue";

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as sceneImage.test.ts's own block.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

vi.mock("@storyreel/core/src/media/musicSearch", () => ({
  searchTrackCandidates: vi.fn(),
  downloadTrack: vi.fn(),
}));
const { searchTrackCandidates, downloadTrack } = await import("@storyreel/core/src/media/musicSearch");
const mockSearchTrackCandidates = vi.mocked(searchTrackCandidates);
const mockDownloadTrack = vi.mocked(downloadTrack);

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

/**
 * Task 3: cues -> archive.org search -> `Asset(kind: "MUSIC")` + a pushed
 * `EdlMusicClip`, with graceful no-match. `searchTrack`/`downloadTrack` are
 * mocked (both are real network calls in `@storyreel/core`'s own
 * `musicSearch.ts`, already proven there); this suite only proves
 * `processMusicCue`'s own persistence/EDL wiring around them.
 */
describe("processMusicCue - search/download/persist", () => {
  const projectId = randomUUID();
  const userId = randomUUID();

  async function createFixtureProject() {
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
  }

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("a cue with a search+download match creates one MUSIC Asset and pushes one EdlMusicClip", async () => {
    await createFixtureProject();

    mockSearchTrackCandidates.mockReset().mockResolvedValueOnce([
      {
        identifier: "calm-ambient-track",
        title: "Calm Ambient",
        artist: "Jane Composer",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
      },
    ]);
    mockDownloadTrack.mockReset().mockResolvedValueOnce(Buffer.from("fake-mp3-bytes"));

    const llm = new MockLLMProvider();
    llm.queueResult({
      cues: [{ mood_genre: "gentle acoustic folk", placement: "whole_piece", loudness_intent: "background" }],
    });

    const result = await processMusicCue({ jobId: randomUUID(), projectId }, { prisma, llm });
    expect(result.cues.length).toBe(1);

    const assets = await prisma.asset.findMany({ where: { projectId, kind: "MUSIC" } });
    expect(assets.length).toBe(1);
    expect(assets[0]?.params).toMatchObject({
      title: "Calm Ambient",
      artist: "Jane Composer",
      source: "archive.org",
      license: "https://creativecommons.org/licenses/by/4.0/",
    });

    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const edl = project.edl as { tracks: { music: { assetId: string; start: number; end: number }[] } };
    expect(edl.tracks.music.length).toBe(1);
    expect(edl.tracks.music[0]?.assetId).toBe(assets[0]?.id);
    expect(edl.tracks.music[0]?.start).toBe(0);
    expect(edl.tracks.music[0]?.end).toBe(16);
  });

  it("a cue with no search match still succeeds the job, with tracks.music missing that cue's clip", async () => {
    mockSearchTrackCandidates.mockReset().mockResolvedValueOnce([]);
    mockDownloadTrack.mockReset();

    const llm = new MockLLMProvider();
    llm.queueResult({
      cues: [{ mood_genre: "tense orchestral strings", placement: "whole_piece", loudness_intent: "prominent" }],
    });

    const result = await processMusicCue({ jobId: randomUUID(), projectId }, { prisma, llm });
    expect(result.cues.length).toBe(1);
    expect(mockDownloadTrack).not.toHaveBeenCalled();

    const assets = await prisma.asset.findMany({ where: { projectId, kind: "MUSIC" } });
    // Only the previous test's asset exists -- this cue added none.
    expect(assets.length).toBe(1);

    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const edl = project.edl as { tracks: { music: unknown[] } };
    // Still just the previous test's one clip -- this no-match cue added none.
    expect(edl.tracks.music.length).toBe(1);
  });
});
