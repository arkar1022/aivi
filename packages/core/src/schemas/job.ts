import { z } from "zod";
import { jobStatusSchema, jobTypeSchema } from "./enums";

export const jobSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  sceneId: z.string().nullable().optional(),
  type: jobTypeSchema,
  status: jobStatusSchema,
  attempt: z.number().int().default(0),
  maxAttempts: z.number().int().positive(),
  provider: z.string().nullable().optional(),
  credentialId: z.string().nullable().optional(),
  idempotencyKey: z.string(),
  errorCode: z.string().nullable().optional(), // normalized (§8.2)
  errorMessage: z.string().nullable().optional(),
  startedAt: z.date().nullable().optional(),
  finishedAt: z.date().nullable().optional(),
});
export type Job = z.infer<typeof jobSchema>;
