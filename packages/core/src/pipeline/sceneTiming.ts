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

// A scene's clip status, computed on read from its sub-clips; never stored.
export function rollupClipStatus(subClips: { clipStatus: string }[]): string {
  if (subClips.length === 0) return "PENDING";
  const statuses = subClips.map((subClip) => subClip.clipStatus);
  if (statuses.includes("FAILED")) return "FAILED";
  // RUNNING outranks QUEUED: work has actually started on the scene.
  if (statuses.includes("RUNNING")) return "RUNNING";
  if (statuses.includes("QUEUED")) return "QUEUED";
  if (statuses.every((status) => status === "SUCCEEDED" || status === "MANUAL")) return "SUCCEEDED";
  if (statuses.includes("STALE")) return "STALE";
  return "PENDING";
}
