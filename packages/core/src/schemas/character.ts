import { z } from "zod";

export const characterSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  slug: z.string(), // c1..c10, stable id used in scenes
  name: z.string(),
  role: z.string(),
  description: z.string(),
  imagePrompt: z.string(), // editable
  visualAnchor: z.string(),
  lockedAssetId: z.string().nullable().optional(),
  order: z.number().int(),
});
export type Character = z.infer<typeof characterSchema>;
