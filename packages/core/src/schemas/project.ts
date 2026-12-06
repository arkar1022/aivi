import { z } from "zod";
import { layoutSchema, projectStatusSchema } from "./enums";
import { jsonValueSchema } from "./json";

export const projectSchema = z.object({
  id: z.string(),
  userId: z.string(),
  title: z.string(),
  status: projectStatusSchema,
  layout: layoutSchema,
  style: z.string(),
  stylePreset: z.string().nullable().optional(),
  targetSeconds: z.number().int().positive(),
  genre: z.string(),
  audience: z.string(),
  tone: z.string().nullable().optional(),
  brief: z.string(),
  characterNotes: z.string().nullable().optional(),
  language: z.string().default("my-MM"),
  voiceId: z.string().default("my-MM-NilarNeural"),
  speechRate: z.number().int().default(0), // percent
  budgetCapUsd: z.number().nonnegative().nullable().optional(), // Decimal
  story: jsonValueSchema.nullable().optional(), // validated STORY_PLAN output
  edl: jsonValueSchema.nullable().optional(), // current editor state
  version: z.number().int().default(1), // optimistic locking
  createdAt: z.date(),
  updatedAt: z.date(),
});
export type Project = z.infer<typeof projectSchema>;
