import { z } from "zod";
import { assetStatusSchema } from "./enums";

// AGENT_PROMPTS.md §3 scene_batch schema's `shot_type` enum.
export const shotTypeSchema = z.enum([
  "extreme_wide",
  "wide",
  "medium",
  "medium_close",
  "close_up",
  "over_shoulder",
  "pov",
  "insert",
]);
export type ShotType = z.infer<typeof shotTypeSchema>;

export const sceneSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  index: z.number().int().nonnegative(),
  act: z.number().int(),
  durationSec: z.number().positive(),
  characterSlugs: z.array(z.string()),
  speakerSlug: z.string().nullable().optional(),
  objectSlugs: z.array(z.string()).default([]),
  setting: z.string(),
  settingSlug: z.string().nullable().optional(),
  voiceover: z.string(),
  imagePrompt: z.string(),
  motionPrompt: z.string(),
  camera: z.string().nullable().optional(),
  shotType: shotTypeSchema,
  mood: z.string(),
  sfxHint: z.string().nullable().optional(),
  continuityNote: z.string().nullable().optional(),
  onScreenText: z.string().nullable().optional(),
  imageStatus: assetStatusSchema,
  clipStatus: assetStatusSchema,
  audioStatus: assetStatusSchema,
  selectedImageId: z.string().nullable().optional(),
  selectedClipId: z.string().nullable().optional(),
  selectedAudioId: z.string().nullable().optional(),
});
export type Scene = z.infer<typeof sceneSchema>;
