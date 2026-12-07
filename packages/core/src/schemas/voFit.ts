import { z } from "zod";

// AGENT_PROMPTS.md §4 "Schema `vo_fit`":
// {"type":"object","additionalProperties":false,"required":["voiceover"],
//  "properties":{"voiceover":{"type":"string"}}}
export const voFitSchema = z
  .object({
    voiceover: z.string(),
  })
  .strict();
export type VoFit = z.infer<typeof voFitSchema>;

/**
 * AGENT_PROMPTS.md §4 "System prompt", transcribed verbatim. Static text
 * only -- per-call variables (language_name, measured_seconds, max_seconds,
 * max_units, unit_name, scene_context) live in the input object sent
 * alongside this prompt, not interpolated into the prompt text itself.
 */
export function buildVoFitterSystemPrompt(): string {
  return (
    "You shorten one line of narration so it can be spoken within a time limit,\n" +
    "keeping its meaning, tone and story role. Language: {language_name}, Unicode.\n" +
    "Rules: keep names; keep the key event; remove filler and secondary clauses;\n" +
    "spoken style; no emojis; numbers as words. Return JSON only."
  );
}
