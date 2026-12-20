import { z } from "zod";

// Transcribed verbatim from AGENT_PROMPTS.md §2's `story_plan` JSON schema,
// plus the server-side checks that section calls out as enforced in Zod
// rather than the JSON schema itself (strict mode may reject maxItems):
// characters.length <= 10; slugs unique & match ^c([1-9]|10)$; acts contiguous
// 1..scene_count; reference_image_ids exist; no empty prompts.

export const storyPlanCharacterSchema = z.object({
  slug: z.string(), // c1..c10, stable id
  name: z.string(),
  name_en: z.string(),
  role: z.enum([
    "protagonist",
    "antagonist",
    "supporting",
    "mentor",
    "comic_relief",
    "narrator_visible",
    "other",
  ]),
  description: z.string(),
  personality: z.string(),
  visual_anchor: z.string(),
  image_prompt: z.string(),
  reference_image_ids: z.array(z.string()),
  voice_hint: z.string().nullable(),
});
export type StoryPlanCharacter = z.infer<typeof storyPlanCharacterSchema>;

export const storyPlanObjectSchema = z.object({
  slug: z.string(), // o1..o8, stable id
  name: z.string(),
  name_en: z.string(),
  kind: z.enum(["prop", "vehicle", "building", "location", "other"]),
  description: z.string(),
  visual_anchor: z.string(),
  image_prompt: z.string(),
  reference_image_ids: z.array(z.string()),
});
export type StoryPlanObject = z.infer<typeof storyPlanObjectSchema>;

export const storyPlanSettingSchema = z.object({
  slug: z.string(), // s1..sN
  name: z.string(),
  description_en: z.string(),
});
export type StoryPlanSetting = z.infer<typeof storyPlanSettingSchema>;

export const storyPlanActSchema = z.object({
  act: z.number().int(),
  title: z.string(),
  summary: z.string(),
  scene_start: z.number().int(),
  scene_end: z.number().int(),
});
export type StoryPlanAct = z.infer<typeof storyPlanActSchema>;

const baseStoryPlanSchema = z.object({
  title: z.string(),
  title_en: z.string(),
  logline: z.string(),
  synopsis: z.string(),
  style_block: z.string(),
  characters: z.array(storyPlanCharacterSchema),
  objects: z.array(storyPlanObjectSchema),
  settings: z.array(storyPlanSettingSchema),
  acts: z.array(storyPlanActSchema),
});
export type StoryPlan = z.infer<typeof baseStoryPlanSchema>;

const CHARACTER_SLUG_RE = /^c([1-9]|10)$/;
const OBJECT_SLUG_RE = /^o[1-8]$/;

/**
 * Builds the full story_plan Zod schema, including the server-side checks
 * AGENT_PROMPTS.md §2 calls out (characters.length <= 10; slugs unique and
 * matching ^c([1-9]|10)$; acts contiguous 1..scene_count; reference_image_ids
 * exist against the project's uploaded reference images; no empty prompts).
 *
 * `scene_count` and `referenceImageIds` are passed in by the caller (the
 * server knows them from the request/project; they are not part of the LLM
 * output itself).
 */
export function buildStoryPlanSchema(opts: { sceneCount: number; referenceImageIds: string[] }) {
  const knownReferenceImageIds = new Set(opts.referenceImageIds);

  return baseStoryPlanSchema.superRefine((plan, ctx) => {
    if (plan.characters.length > 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["characters"],
        message: `characters.length must be <= 10, got ${plan.characters.length}`,
      });
    }

    const seenSlugs = new Set<string>();
    plan.characters.forEach((character, index) => {
      if (!CHARACTER_SLUG_RE.test(character.slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["characters", index, "slug"],
          message: `character slug "${character.slug}" must match ^c([1-9]|10)$`,
        });
      }
      if (seenSlugs.has(character.slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["characters", index, "slug"],
          message: `duplicate character slug "${character.slug}"`,
        });
      }
      seenSlugs.add(character.slug);

      if (character.image_prompt.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["characters", index, "image_prompt"],
          message: "image_prompt must not be empty",
        });
      }
      if (character.visual_anchor.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["characters", index, "visual_anchor"],
          message: "visual_anchor must not be empty",
        });
      }

      character.reference_image_ids.forEach((refId, refIndex) => {
        if (!knownReferenceImageIds.has(refId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["characters", index, "reference_image_ids", refIndex],
            message: `reference_image_ids references unknown id "${refId}"`,
          });
        }
      });
    });

    if (plan.objects.length > 8) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["objects"],
        message: `objects.length must be <= 8, got ${plan.objects.length}`,
      });
    }

    const seenObjectSlugs = new Set<string>();
    plan.objects.forEach((object, index) => {
      if (!OBJECT_SLUG_RE.test(object.slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["objects", index, "slug"],
          message: `object slug "${object.slug}" must match ^o[1-8]$`,
        });
      }
      if (seenObjectSlugs.has(object.slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["objects", index, "slug"],
          message: `duplicate object slug "${object.slug}"`,
        });
      }
      seenObjectSlugs.add(object.slug);

      if (object.image_prompt.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["objects", index, "image_prompt"],
          message: "image_prompt must not be empty",
        });
      }
      if (object.visual_anchor.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["objects", index, "visual_anchor"],
          message: "visual_anchor must not be empty",
        });
      }

      object.reference_image_ids.forEach((refId, refIndex) => {
        if (!knownReferenceImageIds.has(refId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["objects", index, "reference_image_ids", refIndex],
            message: `reference_image_ids references unknown id "${refId}"`,
          });
        }
      });
    });

    if (plan.style_block.trim() === "") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["style_block"],
        message: "style_block must not be empty",
      });
    }

    // Acts must be contiguous 1..scene_count with no gaps or overlaps,
    // ordered by act number (ARCHITECTURE.md §15 / AGENT_PROMPTS.md §2 rule 2).
    const sortedActs = [...plan.acts].sort((a, b) => a.scene_start - b.scene_start);
    let expectedNextScene = 1;
    sortedActs.forEach((act) => {
      if (act.scene_start !== expectedNextScene) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["acts"],
          message: `acts must be contiguous 1..scene_count with no gaps/overlaps: expected scene_start ${expectedNextScene}, got ${act.scene_start} (act ${act.act})`,
        });
      }
      if (act.scene_end < act.scene_start) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["acts"],
          message: `act ${act.act} has scene_end (${act.scene_end}) before scene_start (${act.scene_start})`,
        });
      }
      expectedNextScene = act.scene_end + 1;
    });
    if (plan.acts.length > 0 && expectedNextScene - 1 !== opts.sceneCount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["acts"],
        message: `acts must cover scenes 1..${opts.sceneCount}, last act ends at ${expectedNextScene - 1}`,
      });
    }
  });
}
