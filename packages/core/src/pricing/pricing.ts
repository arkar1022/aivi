/**
 * ARCHITECTURE.md §13 "Cost & time estimate (shown before generation)".
 *
 * Per-scene (5s) Dec 2026 list prices, "keep in a `pricing` config table"
 * per §13's own instruction:
 * - Scene image, GPT-Image-2.5 Flare at low quality: ~$0.04 including
 *   reference-image input; character sheet: ~$0.03. The worker records
 *   actual API token usage when returned.
 * - Video clip, Wan 2.2 i2v: $0.05 (480p) to $0.10 (720p) -- `videoClipUsd`
 *   below is the midpoint of that range, a placeholder until a real
 *   provider/resolution choice replaces it (M3-M5 will know the actual
 *   resolution and provider per project).
 * - LLM: "a few cents per project" -- $0.03 flat per §13.
 */
export const PRICING = {
  sceneImageUsd: 0.04,
  videoClipUsd: 0.075,
  characterImageUsd: 0.03,
  llmPerProjectUsd: 0.03,
} as const;

/**
 * §13: "time = ceil(scenes / available_video_slots) * avg_clip_time + image
 * phase". §13's prose: "with 4-6 parallel video slots a 1-minute video
 * finishes in roughly 5-10 minutes" and "clips ~30-90s each" -- 4 slots /
 * 60s average clip time is the low end of both ranges, a conservative
 * (not optimistic) estimate. M5's real scheduler will supersede this
 * estimate, not replace its formula.
 */
const AVAILABLE_VIDEO_SLOTS = 4;
const AVG_CLIP_TIME_SECONDS = 60;

/** §13: "images ~10-30s each" -- the image phase uses the midpoint, 20s. */
const AVG_IMAGE_TIME_SECONDS = 20;

export interface EstimateProjectInput {
  sceneCount: number;
  characterCount: number;
}

export interface EstimateProjectResult {
  costUsd: number;
  timeSeconds: number;
}

/**
 * `estimate = Σ(scene_count × unit prices) + characters × image price` and
 * `time = ceil(scenes / available_video_slots) × avg_clip_time + image
 * phase` (ARCHITECTURE.md §13).
 */
export function estimateProject({ sceneCount, characterCount }: EstimateProjectInput): EstimateProjectResult {
  const sceneCostUsd = sceneCount * (PRICING.sceneImageUsd + PRICING.videoClipUsd);
  const characterCostUsd = characterCount * PRICING.characterImageUsd;
  const costUsd = sceneCostUsd + characterCostUsd + PRICING.llmPerProjectUsd;

  const videoPhaseSeconds = Math.ceil(sceneCount / AVAILABLE_VIDEO_SLOTS) * AVG_CLIP_TIME_SECONDS;
  const imagePhaseSeconds = sceneCount * AVG_IMAGE_TIME_SECONDS;
  const timeSeconds = videoPhaseSeconds + imagePhaseSeconds;

  return { costUsd, timeSeconds };
}
