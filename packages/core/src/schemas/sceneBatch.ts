import { z } from "zod";
import { shotTypeSchema } from "./scene";
import { MAX_SUB_CLIPS_PER_SCENE, PROVIDER_CLIP_MAX_SEC, SCENE_MAX_SEC, SUB_CLIP_MIN_SEC } from "../pipeline/sceneTiming";

// Transcribed verbatim from AGENT_PROMPTS.md §3's `scene_batch` JSON schema,
// plus the server checks that section names: indices exactly the requested
// from..to range; duration_sec in (0, 5]; character slugs exist in the
// supplied set. (VO budget is checked separately, via burmeseSyllables.ts +
// ARCHITECTURE.md §6.1 -- not part of this schema.)

export const cameraMoveSchema = z.enum([
  "static",
  "slow_push_in",
  "slow_pull_out",
  "pan_left",
  "pan_right",
  "tilt_up",
  "tilt_down",
  "orbit_slight",
]);
export type CameraMove = z.infer<typeof cameraMoveSchema>;

export const sceneBatchSubClipSchema = z.object({
  order: z.number().int(),
  duration_sec: z.number(),
  image_source: z.enum(["scene_image", "fresh"]),
  image_prompt: z.string().nullable(),
  motion_prompt: z.string(),
  camera: cameraMoveSchema,
});
export type SceneBatchSubClip = z.infer<typeof sceneBatchSubClipSchema>;

export const sceneBatchSceneSchema = z.object({
  index: z.number().int(),
  act: z.number().int(),
  duration_sec: z.number(),
  sub_clips: z.array(sceneBatchSubClipSchema),
  characters: z.array(z.string()),
  speaker_slug: z.string().nullable(),
  objects: z.array(z.string()),
  setting_slug: z.string().nullable(),
  voiceover: z.string(),
  image_prompt: z.string(),
  motion_prompt: z.string(),
  camera: cameraMoveSchema,
  shot_type: shotTypeSchema,
  mood: z.string(),
  sfx_hint: z.string().nullable(),
  on_screen_text: z.string().nullable(),
  continuity_note: z.string().nullable(),
});
export type SceneBatchScene = z.infer<typeof sceneBatchSceneSchema>;

const baseSceneBatchSchema = z.object({
  scenes: z.array(sceneBatchSceneSchema),
});
export type SceneBatch = z.infer<typeof baseSceneBatchSchema>;

/**
 * Builds the full scene_batch Zod schema, including the server checks
 * AGENT_PROMPTS.md §3 names: indices exactly the requested from..to range;
 * duration_sec in (0, 5]; character slugs exist in the supplied set.
 *
 * `fromIndex`/`toIndex`/`knownCharacterSlugs` are passed in by the caller
 * (the server knows the requested chunk range and the approved story plan's
 * character slugs; they are not part of the LLM output itself).
 */
export function buildSceneBatchSchema(opts: {
  fromIndex: number;
  toIndex: number;
  knownCharacterSlugs: string[];
  knownObjectSlugs?: string[];
  languageCode?: string;
  scriptStyle?: string | null;
}) {
  const knownSlugs = new Set(opts.knownCharacterSlugs);
  const knownObjectSlugs = new Set(opts.knownObjectSlugs ?? []);
  const danglingBurmeseEnding = /(?:နဲ့|သလို|တဲ့|သော|သည့်|ပြီး|ပေမယ့်|ပေမဲ့|ကြောင့်|လို့|ဖို့|ရန်|အတွက်|ကို|က|မှ|မှာ|တော့|ထက်|အထိ|အဖြစ်|ထဲမှာ|အောက်မှာ|ပေါ်မှာ)$/u;

  return baseSceneBatchSchema.superRefine((batch, ctx) => {
    const expectedIndices: number[] = [];
    for (let i = opts.fromIndex; i <= opts.toIndex; i += 1) expectedIndices.push(i);

    const actualIndices = batch.scenes.map((scene) => scene.index);
    const indicesMatch =
      actualIndices.length === expectedIndices.length &&
      actualIndices.every((value, i) => value === expectedIndices[i]);
    if (!indicesMatch) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scenes"],
        message: `scene indices must be exactly ${opts.fromIndex}..${opts.toIndex} in order, got [${actualIndices.join(", ")}]`,
      });
    }

    batch.scenes.forEach((scene, index) => {
      if (!(scene.duration_sec >= SUB_CLIP_MIN_SEC && scene.duration_sec <= SCENE_MAX_SEC)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenes", index, "duration_sec"],
          message: `duration_sec must be in [${SUB_CLIP_MIN_SEC}, ${SCENE_MAX_SEC}], got ${scene.duration_sec}`,
        });
      }

      if (scene.sub_clips.length < 1 || scene.sub_clips.length > MAX_SUB_CLIPS_PER_SCENE) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenes", index, "sub_clips"], message: `sub_clips must contain 1..${MAX_SUB_CLIPS_PER_SCENE} entries` });
      }
      let subClipTotal = 0;
      scene.sub_clips.forEach((subClip, subIndex) => {
        if (subClip.order !== subIndex + 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenes", index, "sub_clips", subIndex, "order"], message: "sub-clip orders must be contiguous starting at 1" });
        if (subClip.duration_sec < SUB_CLIP_MIN_SEC || subClip.duration_sec > PROVIDER_CLIP_MAX_SEC) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenes", index, "sub_clips", subIndex, "duration_sec"], message: `sub-clip duration_sec must be in [${SUB_CLIP_MIN_SEC}, ${PROVIDER_CLIP_MAX_SEC}]` });
        subClipTotal += subClip.duration_sec;
        if (subClip.image_source === "fresh" && !subClip.image_prompt?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenes", index, "sub_clips", subIndex, "image_prompt"], message: "fresh sub-clip requires a non-empty image_prompt" });
        if (subClip.image_source === "scene_image" && subClip.image_prompt !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenes", index, "sub_clips", subIndex, "image_prompt"], message: "scene_image sub-clip image_prompt must be null" });
      });
      if (scene.sub_clips[0]?.image_source !== "scene_image") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenes", index, "sub_clips", 0, "image_source"], message: "first sub-clip must use scene_image" });
      if (Math.abs(subClipTotal - scene.duration_sec) > 0.25) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenes", index, "sub_clips"], message: "sub-clip durations must sum to scene duration within 0.25 seconds" });

      if (opts.languageCode === "my-MM") {
        const line = scene.voiceover.trim();
        const withoutStop = line.replace(/[။!?]+$/u, "").trim();
        if (!/[။]$/u.test(line)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["scenes", index, "voiceover"],
            message: `scene ${scene.index} Burmese voiceover must end with a complete sentence and "။"`,
          });
        }
        if (danglingBurmeseEnding.test(withoutStop)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["scenes", index, "voiceover"],
            message: `scene ${scene.index} Burmese voiceover ends with an unfinished connector or clause; rewrite it as a complete spoken sentence`,
          });
        }
      }

      scene.characters.forEach((slug, charIndex) => {
        if (!knownSlugs.has(slug)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["scenes", index, "characters", charIndex],
            message: `character slug "${slug}" is not in the supplied set`,
          });
        }
      });

      if (opts.scriptStyle === "mixed" && scene.speaker_slug !== null && !knownSlugs.has(scene.speaker_slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenes", index, "speaker_slug"],
          message: `speaker_slug "${scene.speaker_slug}" is not in the supplied set`,
        });
      }

      scene.objects.forEach((slug, objectIndex) => {
        if (!knownObjectSlugs.has(slug)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["scenes", index, "objects", objectIndex],
            message: `object slug "${slug}" is not in the supplied set`,
          });
        }
      });
    });
  });
}
