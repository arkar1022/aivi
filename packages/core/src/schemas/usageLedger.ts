import { z } from "zod";

export const usageLedgerSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  credentialId: z.string().nullable().optional(),
  provider: z.string(),
  units: z.number(),
  unitType: z.string(),
  costUsd: z.number().nonnegative(), // Decimal
  at: z.date(),
});
export type UsageLedger = z.infer<typeof usageLedgerSchema>;
