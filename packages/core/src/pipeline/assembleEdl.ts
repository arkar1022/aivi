import type { Asset } from "../schemas/asset";
import type { Scene } from "../schemas/scene";
import type { Layout } from "../schemas/enums";
import type { Edl, EdlVideoClip, EdlVoiceClip, EdlSubtitleCue } from "../schemas/edl";
import { VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER } from "../media/sizes";
import { VO_PADDING_SEC } from "./sceneTiming";
import { countBurmeseSyllables } from "../text/burmeseSyllables";

// ARCHITECTURE.md §6.1: "VO must end by `duration_sec - VO_PADDING (0.3s)`".
// Same constant, same name and value, as apps/worker/src/processors/
// ttsFitCheck.ts's `VO_PADDING_SEC` (0.3) -- that file is outside this
// task's Files allowed, so it can't be imported directly; redefined here
// under the *same* name/value rather than a new one, per the brief.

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

export interface EdlSubClipInput {
  order: number;
  selectedClipId: string | null;
}

export type EdlSceneInput = Scene & { subClips?: EdlSubClipInput[] };

function sentences(text: string, language: string): string[] {
  const pieces = language === "my-MM" ? text.match(/[^။]+။?/gu) : text.match(/[^.!?]+[.!?]?/gu);
  return (pieces ?? []).map((piece) => piece.trim()).filter(Boolean);
}

function sentenceWeight(text: string, language: string): number {
  return Math.max(1, language === "my-MM" ? countBurmeseSyllables(text) : text.trim().split(/\s+/u).length);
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
  project: { layout: Layout; language?: string },
  scenes: EdlSceneInput[],
  assets: Asset[],
): AssembleEdlResult {
  const warnings: string[] = [];
  const videoTrack: EdlVideoClip[] = [];
  const voiceTrack: EdlVoiceClip[] = [];
  const subtitleTrack: EdlSubtitleCue[] = [];

  const sortedScenes = [...scenes].sort((a, b) => a.index - b.index);

  let cursor = 0;
  for (const scene of sortedScenes) {
    const orderedSubClips = [...(scene.subClips ?? [])].sort((a, b) => a.order - b.order);
    const clipAssets = orderedSubClips.map((subClip) => subClip.selectedClipId ? assets.find((a) => a.id === subClip.selectedClipId) : undefined);
    const audioAsset = scene.selectedAudioId
      ? assets.find((a) => a.id === scene.selectedAudioId)
      : undefined;

    if (orderedSubClips.length === 0 || clipAssets.some((clip) => !clip) || !audioAsset) {
      warnings.push(`scene ${scene.index}: missing clip/audio asset, skipped`);
      continue;
    }

    if (clipAssets.some((clip) => clip?.durationSec == null) || audioAsset.durationSec == null) {
      warnings.push(`scene ${scene.index}: missing clip/audio duration, skipped`);
      continue;
    }

    const clipDurationSec = clipAssets.reduce((sum, clip) => sum + clip!.durationSec!, 0);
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
    const group = `scene-${scene.index}`;
    let clipStart = start;
    orderedSubClips.forEach((subClip, i) => {
      const clip = clipAssets[i]!;
      videoTrack.push({
        id: `v-scene-${scene.index}-${subClip.order}`,
        group,
        assetId: clip.id,
        start: clipStart,
        in: 0,
        out: clip.durationSec!,
        speed,
        ...(i === orderedSubClips.length - 1 && freezeTailSec !== undefined ? { freezeTailSec } : {}),
      });
      clipStart += clip.durationSec! / speed;
    });

    voiceTrack.push({
      id: `a-scene-${scene.index}`,
      group,
      assetId: audioAsset.id,
      start,
      gainDb: 0,
    });

    // The narration text is the source of truth; subtitle sidecar assets are
    // optional downloads and must not control whether captions burn into export.
    const lines = sentences(scene.voiceover, project.language ?? "my-MM");
    const weights = lines.map((line) => sentenceWeight(line, project.language ?? "my-MM"));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let cueStart = start;
    lines.forEach((line, i) => {
      const end = i === lines.length - 1 ? start + effectiveDurationSec : cueStart + audioAsset.durationSec! * weights[i]! / totalWeight;
      subtitleTrack.push({ id: `s-scene-${scene.index}-${i + 1}`, group, start: cueStart, end, text: line, style: "default" });
      cueStart = end;
    });

    cursor += effectiveDurationSec;
  }

  const size = VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].provider720p;

  const edl: Edl = {
    version: 4,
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
        // A proportional frame size: portrait captions need less height and
        // must wrap within the narrow safe area.
        size: project.layout === "PORTRAIT" ? 30 : 36,
        color: "#FFFFFF",
        outline: 3,
        outlineColor: "#000000",
        position: "bottom",
      },
    },
  };

  return { edl, warnings };
}
