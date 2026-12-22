import { z } from "zod";
import { creationModeSchema, layoutSchema, projectStatusSchema, projectStyleModeSchema } from "./enums";
import { jsonValueSchema } from "./json";

export const projectSchema = z.object({
  id: z.string(),
  userId: z.string(),
  title: z.string(),
  status: projectStatusSchema,
  layout: layoutSchema,
  /// How this project was started: "AI_GENERATED" (default) or
  /// "ADAPTATION" (Adapt-a-Story, pasted source text).
  creationMode: creationModeSchema.default("AI_GENERATED"),
  /// The pasted source text for an ADAPTATION project; null otherwise.
  sourceText: z.string().nullable().optional(),
  style: z.string(),
  stylePreset: z.string().nullable().optional(),
  /// Which baseline visual style to seed into `style` server-side at
  /// creation: "REALISTIC" (default) or "CARTOON" seed a fixed baseline
  /// when `style` is left empty; "CUSTOM" leaves the caller's `style` text
  /// untouched.
  styleMode: projectStyleModeSchema.default("REALISTIC"),
  targetSeconds: z.number().int().positive(),
  genre: z.string(),
  audience: z.string(),
  tone: z.string().nullable().optional(),
  brief: z.string(),
  characterNotes: z.string().nullable().optional(),
  language: z.string().default("my-MM"),
  voiceId: z.string().default("my-MM-NilarNeural"),
  speechRate: z.number().int().default(0), // percent, -20..20
  ttsEngine: z.enum(["edge", "myanmar_tts", "muse"]).default("edge"),
  /// Which image provider to use for this project's scene/character images:
  /// "auto" (default) prefers the free Cloudflare FLUX.1-schnell model and
  /// only falls back to OpenAI when a request needs reference images
  /// (Cloudflare is text-to-image only), which can make Cloudflare- and
  /// OpenAI-generated images look stylistically inconsistent within the
  /// same project; "openai" always uses OpenAI so every image in the
  /// project shares one model's look, at full OpenAI cost; "muse" uses
  /// Meta Muse.
  imageProvider: z.enum(["auto", "openai", "muse"]).default("auto"),
  /// Which motion/video provider to use for this project's clips: "auto"
  /// (default, current providers) or "muse" (Meta Muse, direct video
  /// generation).
  motionProvider: z.enum(["auto", "muse"]).default("auto"),
  budgetCapUsd: z.number().nonnegative().nullable().optional(), // Decimal
  story: jsonValueSchema.nullable().optional(), // validated STORY_PLAN output
  edl: jsonValueSchema.nullable().optional(), // current editor state
  version: z.number().int().default(1), // optimistic locking
  createdAt: z.date(),
  updatedAt: z.date(),
});
export type Project = z.infer<typeof projectSchema>;
