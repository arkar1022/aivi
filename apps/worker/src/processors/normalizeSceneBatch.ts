import { PROVIDER_CLIP_MAX_SEC } from "@storyreel/core";

/** Correct mechanical JSON-shape mistakes while preserving the LLM's scene text. */
export function normalizeSceneBatch(value: unknown, languageCode: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const batch = value as Record<string, unknown>;
  if (!Array.isArray(batch.scenes)) return value;

  return {
    ...batch,
    scenes: batch.scenes.map((rawScene) => {
      if (!rawScene || typeof rawScene !== "object" || Array.isArray(rawScene)) return rawScene;
      const scene = rawScene as Record<string, unknown>;
      const normalized: Record<string, unknown> = { ...scene };

      if (Array.isArray(scene.sub_clips)) {
        const clips: unknown[] = [];
        for (const rawClip of scene.sub_clips) {
          if (!rawClip || typeof rawClip !== "object" || Array.isArray(rawClip)) {
            clips.push(rawClip);
            continue;
          }
          const clip = rawClip as Record<string, unknown>;
          const base = { ...clip, ...(clip.image_source === "scene_image" ? { image_prompt: null } : {}) };
          const duration = clip.duration_sec;
          if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= PROVIDER_CLIP_MAX_SEC) {
            clips.push(base);
            continue;
          }
          const pieces = Math.ceil(duration / PROVIDER_CLIP_MAX_SEC);
          // Scenes above the validated 30-second maximum should remain invalid.
          if (pieces > 8) {
            clips.push(base);
            continue;
          }
          const each = Math.round((duration / pieces) * 1000) / 1000;
          for (let i = 0; i < pieces; i++) {
            clips.push({ ...base, duration_sec: i === pieces - 1 ? Math.round((duration - each * i) * 1000) / 1000 : each });
          }
        }
        normalized.sub_clips = clips.map((clip, index) =>
          clip && typeof clip === "object" && !Array.isArray(clip) ? { ...clip, order: index + 1 } : clip,
        );
      }

      if (languageCode === "my-MM" && typeof scene.voiceover === "string") {
        const line = scene.voiceover.trim();
        if (line && !line.endsWith("။") && /[\p{Script=Myanmar}]$/u.test(line)) {
          normalized.voiceover = `${line}။`;
        }
      }
      return normalized;
    }),
  };
}
