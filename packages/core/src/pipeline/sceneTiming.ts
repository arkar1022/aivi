export const PROVIDER_CLIP_MAX_SEC = 5;
export const SUB_CLIP_MIN_SEC = 1;
export const SCENE_MAX_SEC = 30;
export const TARGET_AVG_SCENE_SEC = 8;
export const MAX_SUB_CLIPS_PER_SCENE = 8;
export const VO_PADDING_SEC = 0.3;
export const VO_SYLLABLES_PER_SEC = 14 / 5;

export function sceneCountFor(targetSeconds: number): number {
  return Math.ceil(targetSeconds / TARGET_AVG_SCENE_SEC);
}

export function voMaxUnitsFor(durationSec: number): number {
  return Math.round(durationSec * VO_SYLLABLES_PER_SEC);
}
