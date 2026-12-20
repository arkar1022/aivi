import { z } from "zod";
import { assetKindSchema, assetSourceSchema } from "./enums";
import { jsonValueSchema } from "./json";

export const assetSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  sceneId: z.string().nullable().optional(),
  characterId: z.string().nullable().optional(),
  objectId: z.string().nullable().optional(),
  kind: assetKindSchema,
  source: assetSourceSchema,
  provider: z.string().nullable().optional(),
  credentialId: z.string().nullable().optional(),
  storageKey: z.string(),
  mime: z.string(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  durationSec: z.number().positive().nullable().optional(),
  inputHash: z.string(), // sha256 of (provider, model, prompt, refs, params)
  params: jsonValueSchema,
  costUsd: z.number().nonnegative().nullable().optional(), // Decimal
  version: z.number().int(),
  createdAt: z.date(),
});
export type Asset = z.infer<typeof assetSchema>;
