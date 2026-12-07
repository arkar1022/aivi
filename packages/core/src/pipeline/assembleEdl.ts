import type { Asset } from "../schemas/asset";
import type { Scene } from "../schemas/scene";
import type { Layout } from "../schemas/enums";
import type { Edl, EdlVideoClip, EdlVoiceClip, EdlSubtitleCue } from "../schemas/edl";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER } from "../media/sizes";

// ARCHITECTURE.md §6.1: "VO must end by `duration_sec - VO_PADDING (0.3s)`".
// Same constant, same name and value, as apps/worker/src/processors/
// ttsFitCheck.ts's `VO_PADDING_SEC` (0.3) -- that file is outside this
// task's Files allowed, so it can't be imported directly; redefined here
// under the *same* name/value rather than a new one, per the brief.
const VO_PADDING_SEC = 0.3;

// §6.3 point 3's first scene-extend strategy: play the clip at 0.8x speed.
const EXTEND_SPEED = 0.8;

// Rendered EDL fps: this project's established default (KEN_BURNS_FPS in
// packages/core/src/media/kenBurns.ts, also used by videoProbe.ts's own
// ffmpeg calls) -- 24fps, not §9's example's 30.
const EDL_FPS = 24;

export interface AssembleEdlResult {
  edl: Edl;
  warnings: string[];
}

/**
 * Pure assembly of an EDL (ARCHITECTURE.md §9) from a project's scenes and
 * their resolved assets. No I/O: `scenes`/`assets` are plain arrays the
 * caller already loaded (e.g. via Prisma) -- this function never touches
 * the DB.
 *
 * Scene-extend (§6.3 point 3): only the first two ordered strategies are
 * implemented here (0.8x speed, then hold-last-frame via `freezeTailSec`).
 * The third ("chain a second clip") is explicitly NOT implemented --
 * requiring it falls through with no change and no error (the render step,
 * not this task, would need to decide what to do if even the frame hold
 * isn't enough, which can't happen given the math below: 0.8x + freeze
 * tail always reaches `requiredSec` exactly).
 */
export function assembleEdl(
  project: { layout: Layout },
  scenes: Scene[],
  assets: Asset[],
): AssembleEdlResult {
  const warnings: string[] = [];
  const videoTrack: EdlVideoClip[] = [];
  const voiceTrack: EdlVoiceClip[] = [];
  const subtitleTrack: EdlSubtitleCue[] = [];

  const sortedScenes = [...scenes].sort((a, b) => a.index - b.index);

  let cursor = 0;
  let nextId = 1;

  for (const scene of sortedScenes) {
    const clipAsset = scene.selectedClipId
      ? assets.find((a) => a.id === scene.selectedClipId)
      : undefined;
    const audioAsset = scene.selectedAudioId
      ? assets.find((a) => a.id === scene.selectedAudioId)
      : undefined;

    if (!clipAsset || !audioAsset) {
      warnings.push(`scene ${scene.index}: missing clip/audio asset, skipped`);
      continue;
    }

    if (clipAsset.durationSec == null || audioAsset.durationSec == null) {
      warnings.push(`scene ${scene.index}: missing clip/audio duration, skipped`);
      continue;
    }

    const clipDurationSec = clipAsset.durationSec;
    const requiredSec = audioAsset.durationSec + VO_PADDING_SEC;

    let speed = 1.0;
    let freezeTailSec: number | undefined;
    let effectiveDurationSec = clipDurationSec;

    if (requiredSec <= clipDurationSec) {
      // No change: clip already covers the VO (or is longer -- §6.3 point
      // 4: keep the clip length, silence is fine, never stretch speech).
    } else if (requiredSec <= clipDurationSec / EXTEND_SPEED) {
      speed = EXTEND_SPEED;
      effectiveDurationSec = clipDurationSec / EXTEND_SPEED;
      warnings.push(`scene ${scene.index}: extended via 0.8x playback`);
    } else {
      speed = EXTEND_SPEED;
      const stretchedSec = clipDurationSec / EXTEND_SPEED;
      freezeTailSec = requiredSec - stretchedSec;
      effectiveDurationSec = requiredSec;
      warnings.push(
        `scene ${scene.index}: extended via 0.8x playback + ${freezeTailSec.toFixed(1)}s frame hold`,
      );
    }

    const start = cursor;
    const id = `scene-${nextId}`;
    nextId += 1;

    videoTrack.push({
      id: `v-${id}`,
      assetId: clipAsset.id,
      start,
      in: 0,
      out: clipDurationSec,
      speed,
      ...(freezeTailSec !== undefined ? { freezeTailSec } : {}),
    });

    voiceTrack.push({
      id: `a-${id}`,
      assetId: audioAsset.id,
      start,
      gainDb: 0,
    });

    // Subtitle track: one entry per included scene when a SUBTITLE asset
    // is present for it. No per-cue SRT timing is parsed here (that would
    // need an SRT parser out of scope for this task) -- a simplification:
    // one cue spanning the scene's own [start, start + effectiveDuration),
    // using the scene's `voiceover` text verbatim.
    const subtitleAsset = assets.find((a) => a.sceneId === scene.id && a.kind === "SUBTITLE");
    if (subtitleAsset) {
      subtitleTrack.push({
        id: `s-${id}`,
        start,
        end: start + effectiveDurationSec,
        text: scene.voiceover,
        style: "default",
      });
    }

    cursor += effectiveDurationSec;
  }

  const size = VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].provider720p;

  const edl: Edl = {
    version: 3,
    fps: EDL_FPS,
    width: size.w,
    height: size.h,
    tracks: {
      video: videoTrack,
      voice: voiceTrack,
      music: [],
      subtitle: subtitleTrack,
      overlay: [],
    },
    subtitleStyles: {
      default: {
        font: "Noto Sans Myanmar",
        size: 42,
        color: "#FFFFFF",
        outline: 3,
        position: "bottom",
      },
    },
  };

  return { edl, warnings };
}
