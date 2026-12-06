import { z } from "zod";
import { roleSchema } from "./enums";

export const userSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  role: roleSchema.default("USER"),
  createdAt: z.date(),
});
export type User = z.infer<typeof userSchema>;
