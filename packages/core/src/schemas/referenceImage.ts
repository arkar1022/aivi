import { z } from "zod";
import { refTagSchema } from "./enums";

export const referenceImageSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  storageKey: z.string(),
  tag: refTagSchema, // CHARACTER, STYLE, SETTING, OTHER
  characterId: z.string().nullable().optional(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  consentRealPerson: z.boolean().default(false),
});
export type ReferenceImage = z.infer<typeof referenceImageSchema>;
