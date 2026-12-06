import { z } from "zod";
import { assetStatusSchema } from "./enums";

export const sceneSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  index: z.number().int().nonnegative(),
  durationSec: z.number().positive(),
  characterSlugs: z.array(z.string()),
  setting: z.string(),
  voiceover: z.string(),
  imagePrompt: z.string(),
  motionPrompt: z.string(),
  camera: z.string().nullable().optional(),
  onScreenText: z.string().nullable().optional(),
  imageStatus: assetStatusSchema,
  clipStatus: assetStatusSchema,
  audioStatus: assetStatusSchema,
  selectedImageId: z.string().nullable().optional(),
  selectedClipId: z.string().nullable().optional(),
  selectedAudioId: z.string().nullable().optional(),
});
export type Scene = z.infer<typeof sceneSchema>;
