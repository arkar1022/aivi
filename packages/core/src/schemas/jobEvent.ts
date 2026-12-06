import { z } from "zod";
import { jsonValueSchema } from "./json";

export const jobEventSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  at: z.date(),
  level: z.string(),
  message: z.string(),
  data: jsonValueSchema.nullable().optional(),
});
export type JobEvent = z.infer<typeof jobEventSchema>;
