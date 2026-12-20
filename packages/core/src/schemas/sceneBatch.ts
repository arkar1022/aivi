import { z } from "zod";
import { shotTypeSchema } from "./scene";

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

export const sceneBatchSceneSchema = z.object({
  index: z.number().int(),
  act: z.number().int(),
  duration_sec: z.number(),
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
      if (!(scene.duration_sec > 0 && scene.duration_sec <= 5)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scenes", index, "duration_sec"],
          message: `duration_sec must be in (0, 5], got ${scene.duration_sec}`,
        });
      }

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
