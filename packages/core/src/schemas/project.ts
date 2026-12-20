import { z } from "zod";
import { layoutSchema, projectStatusSchema } from "./enums";
import { jsonValueSchema } from "./json";
import { languageCodeSchema, speechRateSchema } from "./languageVoice";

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
  language: languageCodeSchema.default("my-MM"),
  voiceId: z.string().default("my-MM-NilarNeural"),
  speechRate: speechRateSchema.default(0), // percent, -20..20
  ttsEngine: z.enum(["edge", "myanmar_tts"]).default("edge"),
  /// Which image provider to use for this project's scene/character images:
  /// "auto" (default) prefers the free Cloudflare FLUX.1-schnell model and
  /// only falls back to OpenAI when a request needs reference images
  /// (Cloudflare is text-to-image only), which can make Cloudflare- and
  /// OpenAI-generated images look stylistically inconsistent within the
  /// same project; "openai" always uses OpenAI so every image in the
  /// project shares one model's look, at full OpenAI cost.
  imageProvider: z.enum(["auto", "openai"]).default("auto"),
  budgetCapUsd: z.number().nonnegative().nullable().optional(), // Decimal
  story: jsonValueSchema.nullable().optional(), // validated STORY_PLAN output
  edl: jsonValueSchema.nullable().optional(), // current editor state
  version: z.number().int().default(1), // optimistic locking
  createdAt: z.date(),
  updatedAt: z.date(),
});
export type Project = z.infer<typeof projectSchema>;
