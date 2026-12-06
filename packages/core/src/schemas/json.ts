import { z } from "zod";

// Generic recursive JSON value, used for Prisma `Json?`/`Json` fields
// (Project.story, Project.edl, Asset.params, JobEvent.data, ProviderCredential.meta).
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(jsonValueSchema),
  ]),
);
