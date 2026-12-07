import { describe, expect, it } from "vitest";
import { edlSchema } from "./edl";

// ARCHITECTURE.md §9's own abridged EDL JSON example, transcribed exactly.
const SPEC_EXAMPLE = {
  version: 3,
  fps: 30,
  width: 1280,
  height: 720,
  tracks: {
    video: [
      {
        id: "v1",
        assetId: "clip_01",
        start: 0.0,
        in: 0.0,
        out: 5.0,
        speed: 1.0,
        transition: { type: "crossfade", dur: 0.3 },
      },
    ],
    voice: [{ id: "a1", assetId: "aud_01", start: 0.1, gainDb: 0 }],
    music: [
      { id: "m1", assetId: "music_01", start: 0, end: 60, gainDb: -18, duckUnderVoice: true },
    ],
    subtitle: [{ id: "s1", start: 0.1, end: 4.6, text: "…", style: "default" }],
    overlay: [{ id: "o1", assetId: "logo", start: 0, end: 60, x: 0.9, y: 0.1, scale: 0.15 }],
  },
  subtitleStyles: {
    default: { font: "Noto Sans Myanmar", size: 42, color: "#FFFFFF", outline: 3, position: "bottom" },
  },
};

describe("edlSchema", () => {
  it("parses §9's exact example JSON with no error", () => {
    expect(() => edlSchema.parse(SPEC_EXAMPLE)).not.toThrow();
    const parsed = edlSchema.parse(SPEC_EXAMPLE);
    expect(parsed.tracks.video[0]!.assetId).toBe("clip_01");
    expect(parsed.tracks.video[0]!.freezeTailSec).toBeUndefined();
  });

  it("accepts the disclosed freezeTailSec extension on a video-track entry", () => {
    const withFreeze = {
      ...SPEC_EXAMPLE,
      tracks: {
        ...SPEC_EXAMPLE.tracks,
        video: [{ ...SPEC_EXAMPLE.tracks.video[0]!, freezeTailSec: 1.2 }],
      },
    };
    const parsed = edlSchema.parse(withFreeze);
    expect(parsed.tracks.video[0]!.freezeTailSec).toBe(1.2);
  });

  it("rejects a video-track entry missing assetId", () => {
    const missingAssetId = {
      ...SPEC_EXAMPLE,
      tracks: {
        ...SPEC_EXAMPLE.tracks,
        video: [
          {
            id: "v1",
            start: 0.0,
            in: 0.0,
            out: 5.0,
            speed: 1.0,
          },
        ],
      },
    };
    expect(() => edlSchema.parse(missingAssetId)).toThrow();
  });
});
