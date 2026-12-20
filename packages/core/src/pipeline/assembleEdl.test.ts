import { describe, expect, it } from "vitest";
import { assembleEdl } from "./assembleEdl";
import type { EdlSceneInput } from "./assembleEdl";
import type { Asset } from "../schemas/asset";

// Minimal builders -- only the fields assembleEdl/edl assembly actually
// reads are given real values; the rest are schema-valid filler.
function makeScene(overrides: Partial<EdlSceneInput> & { index: number; id: string }): EdlSceneInput {
  const scene: EdlSceneInput = {
    projectId: "proj_1",
    act: 1,
    durationSec: 5,
    characterSlugs: [],
    objectSlugs: [],
    setting: "a room",
    settingSlug: null,
    voiceover: "hello world",
    imagePrompt: "a room",
    motionPrompt: "pan",
    camera: null,
    shotType: "wide",
    mood: "neutral",
    sfxHint: null,
    continuityNote: null,
    onScreenText: null,
    imageStatus: "SUCCEEDED",
    clipStatus: "SUCCEEDED",
    audioStatus: "SUCCEEDED",
    selectedImageId: null,
    selectedClipId: null,
    selectedAudioId: null,
    ...overrides,
  };
  scene.subClips ??= scene.selectedClipId ? [{ order: 1, selectedClipId: scene.selectedClipId }] : [];
  return scene;
}

function makeAsset(overrides: Partial<Asset> & { id: string; kind: Asset["kind"] }): Asset {
  return {
    projectId: "proj_1",
    sceneId: null,
    characterId: null,
    source: "GENERATED",
    provider: null,
    credentialId: null,
    storageKey: "key",
    mime: "video/mp4",
    width: null,
    height: null,
    durationSec: null,
    inputHash: "hash",
    params: null,
    costUsd: null,
    version: 1,
    createdAt: new Date(),
    ...overrides,
  };
}

const PROJECT = { layout: "LANDSCAPE" as const };

describe("assembleEdl", () => {
  it("case 1: no extend needed when audio shorter than clip minus padding", () => {
    const scene = makeScene({ id: "sc1", index: 0, selectedClipId: "clip1", selectedAudioId: "aud1" });
    const clip = makeAsset({ id: "clip1", kind: "CLIP", sceneId: "sc1", durationSec: 5 });
    const audio = makeAsset({ id: "aud1", kind: "AUDIO", sceneId: "sc1", durationSec: 3 });

    const { edl, warnings } = assembleEdl(PROJECT, [scene], [clip, audio]);

    expect(warnings).toEqual([]);
    expect(edl.tracks.video).toHaveLength(1);
    expect(edl.tracks.video[0]).toMatchObject({ assetId: "clip1", start: 0, in: 0, out: 5, speed: 1.0 });
    expect(edl.tracks.video[0]!.freezeTailSec).toBeUndefined();
    expect(edl.tracks.voice[0]).toMatchObject({ assetId: "aud1", start: 0, gainDb: 0 });
  });

  it("case 2: 0.8x speed alone is sufficient", () => {
    // requiredSec = 4.5 + 0.3 = 4.8; clip 5s; 4.8 > 5 is false actually --
    // pick a clip just short enough that 0.8x (clip/0.8) covers it but
    // native clip doesn't: clip=4s -> native not enough (4.8 > 4), but
    // 4/0.8 = 5 >= 4.8, so 0.8x alone suffices.
    const scene = makeScene({ id: "sc1", index: 0, selectedClipId: "clip1", selectedAudioId: "aud1" });
    const clip = makeAsset({ id: "clip1", kind: "CLIP", sceneId: "sc1", durationSec: 4 });
    const audio = makeAsset({ id: "aud1", kind: "AUDIO", sceneId: "sc1", durationSec: 4.5 });

    const { edl, warnings } = assembleEdl(PROJECT, [scene], [clip, audio]);

    expect(warnings).toEqual(["scene 0: extended via 0.8x playback"]);
    expect(edl.tracks.video[0]).toMatchObject({ assetId: "clip1", start: 0, in: 0, out: 4, speed: 0.8 });
    expect(edl.tracks.video[0]!.freezeTailSec).toBeUndefined();
  });

  it("case 3: 0.8x plus freeze-tail needed", () => {
    // clip=4s, audio=6s -> requiredSec = 6.3; clip/0.8 = 5 < 6.3, so
    // freeze tail needed: 6.3 - 5 = 1.3s.
    const scene = makeScene({ id: "sc1", index: 0, selectedClipId: "clip1", selectedAudioId: "aud1" });
    const clip = makeAsset({ id: "clip1", kind: "CLIP", sceneId: "sc1", durationSec: 4 });
    const audio = makeAsset({ id: "aud1", kind: "AUDIO", sceneId: "sc1", durationSec: 6 });

    const { edl, warnings } = assembleEdl(PROJECT, [scene], [clip, audio]);

    expect(warnings).toEqual(["scene 0: extended via 0.8x playback + 1.3s frame hold"]);
    expect(edl.tracks.video[0]).toMatchObject({
      assetId: "clip1",
      start: 0,
      in: 0,
      out: 4,
      speed: 0.8,
    });
    expect(edl.tracks.video[0]!.freezeTailSec).toBeCloseTo(1.3, 5);
  });

  it("case 4: scene missing a selected asset is skipped, warning pushed, never throws", () => {
    const scene = makeScene({ id: "sc1", index: 3, selectedClipId: null, selectedAudioId: "aud1" });
    const audio = makeAsset({ id: "aud1", kind: "AUDIO", sceneId: "sc1", durationSec: 3 });

    expect(() => assembleEdl(PROJECT, [scene], [audio])).not.toThrow();
    const { edl, warnings } = assembleEdl(PROJECT, [scene], [audio]);

    expect(edl.tracks.video).toHaveLength(0);
    expect(edl.tracks.voice).toHaveLength(0);
    expect(warnings).toEqual(["scene 3: missing clip/audio asset, skipped"]);
  });

  it("case 5: sequential start accumulation reflects a stretched middle scene's effective duration", () => {
    // Scene 0: no extend, clip 5s -> effective 5s.
    // Scene 1: extended via 0.8x alone, clip 4s, audio 4.5s -> effective
    //   duration = 4 / 0.8 = 5s (NOT its nominal durationSec of 5 passed
    //   through makeScene's default, which would coincidentally match --
    //   use a clip whose native duration differs from the nominal
    //   durationSec to make the assertion meaningful).
    // Scene 2's start must equal scene0 effective (5) + scene1 effective
    // (5) = 10, not 5 (scene0 nominal) + scene1 NOMINAL durationSec.
    const scene0 = makeScene({
      id: "sc0",
      index: 0,
      durationSec: 5,
      selectedClipId: "clip0",
      selectedAudioId: "aud0",
    });
    const scene1 = makeScene({
      id: "sc1",
      index: 1,
      durationSec: 3, // nominal differs deliberately from the stretched effective duration (5)
      selectedClipId: "clip1",
      selectedAudioId: "aud1",
    });
    const scene2 = makeScene({
      id: "sc2",
      index: 2,
      durationSec: 4,
      selectedClipId: "clip2",
      selectedAudioId: "aud2",
    });

    const clip0 = makeAsset({ id: "clip0", kind: "CLIP", sceneId: "sc0", durationSec: 5 });
    const audio0 = makeAsset({ id: "aud0", kind: "AUDIO", sceneId: "sc0", durationSec: 3 });

    const clip1 = makeAsset({ id: "clip1", kind: "CLIP", sceneId: "sc1", durationSec: 4 });
    const audio1 = makeAsset({ id: "aud1", kind: "AUDIO", sceneId: "sc1", durationSec: 4.5 });

    const clip2 = makeAsset({ id: "clip2", kind: "CLIP", sceneId: "sc2", durationSec: 6 });
    const audio2 = makeAsset({ id: "aud2", kind: "AUDIO", sceneId: "sc2", durationSec: 2 });

    const { edl, warnings } = assembleEdl(
      PROJECT,
      [scene0, scene1, scene2],
      [clip0, audio0, clip1, audio1, clip2, audio2],
    );

    expect(warnings).toEqual(["scene 1: extended via 0.8x playback"]);
    expect(edl.tracks.video[0]!.start).toBe(0);
    expect(edl.tracks.video[1]!.start).toBe(5); // scene0 effective duration
    expect(edl.tracks.voice[1]!.start).toBe(5);
    expect(edl.tracks.video[2]!.start).toBe(10); // 5 (scene0) + 5 (scene1 stretched, not nominal 3)
    expect(edl.tracks.voice[2]!.start).toBe(10);
  });

  it("groups three sub-clips under one voice, stretches them together and freezes only the last", () => {
    const first = makeScene({ id: "sc1", index: 1, durationSec: 12, voiceover: "First sentence. Second sentence!", selectedAudioId: "aud1", subClips: [
      { order: 3, selectedClipId: "clip3" }, { order: 1, selectedClipId: "clip1" }, { order: 2, selectedClipId: "clip2" },
    ] });
    const second = makeScene({ id: "sc2", index: 2, selectedClipId: "clip4", selectedAudioId: "aud2" });
    const clips = [1, 2, 3].map((i) => makeAsset({ id: `clip${i}`, kind: "CLIP", sceneId: "sc1", durationSec: 4 }));
    clips.push(makeAsset({ id: "clip4", kind: "CLIP", sceneId: "sc2", durationSec: 5 }));
    const audio1 = makeAsset({ id: "aud1", kind: "AUDIO", sceneId: "sc1", durationSec: 16 });
    const audio2 = makeAsset({ id: "aud2", kind: "AUDIO", sceneId: "sc2", durationSec: 3 });
    const { edl } = assembleEdl({ layout: "LANDSCAPE", language: "en-US" }, [first, second], [...clips, audio1, audio2]);
    expect(edl.version).toBe(4);
    expect(edl.tracks.video.map((v) => v.assetId)).toEqual(["clip1", "clip2", "clip3", "clip4"]);
    expect(edl.tracks.video.slice(0, 3).map((v) => v.start)).toEqual([0, 5, 10]);
    expect(edl.tracks.video.slice(0, 3).map((v) => v.group)).toEqual(["scene-1", "scene-1", "scene-1"]);
    expect(edl.tracks.video.slice(0, 3).map((v) => v.speed)).toEqual([0.8, 0.8, 0.8]);
    expect(edl.tracks.video[0]?.freezeTailSec).toBeUndefined();
    expect(edl.tracks.video[1]?.freezeTailSec).toBeUndefined();
    expect(edl.tracks.video[2]?.freezeTailSec).toBeCloseTo(1.3);
    expect(edl.tracks.video[3]?.start).toBeCloseTo(16.3);
    expect(edl.tracks.voice).toHaveLength(2);
    expect(edl.tracks.voice[0]).toMatchObject({ group: "scene-1", start: 0 });
    expect(edl.tracks.subtitle.slice(0, 2).map((cue) => cue.text)).toEqual(["First sentence.", "Second sentence!"]);
    expect(edl.tracks.subtitle[1]?.end).toBeCloseTo(16.3);
  });
});
