import { z } from "zod";
import { credStatusSchema } from "./enums";
import { jsonValueSchema } from "./json";

export const providerCredentialSchema = z.object({
  id: z.string(),
  provider: z.string(), // openai, gemini, hf_space, fal, replicate, azure_tts, edge_tts
  label: z.string(), // "HF account 3", "Gemini project B"
  secretEnc: z.instanceof(Buffer), // AES-256-GCM, key from env MASTER_KEY / KMS
  enabled: z.boolean().default(true),
  status: credStatusSchema,
  cooldownUntil: z.date().nullable().optional(),
  quotaResetAt: z.date().nullable().optional(),
  maxConcurrency: z.number().int().positive().default(1),
  inFlight: z.number().int().nonnegative().default(0), // mirrored in Redis for atomic counters
  dailyLimit: z.number().int().positive().nullable().optional(), // optional soft cap
  usedToday: z.number().int().nonnegative().default(0),
  priority: z.number().int().default(100),
  lastError: z.string().nullable().optional(),
  lastCheckedAt: z.date().nullable().optional(),
  meta: jsonValueSchema.nullable().optional(), // e.g. { spaceId, model, tier: "pro" }
});
export type ProviderCredential = z.infer<typeof providerCredentialSchema>;
