import type { ZodType } from "zod";
import type { LLMProvider, ProviderContext } from "../providers/types";
import { ProviderError } from "../providers/ProviderError";

export interface LLMJsonRequest<T> {
  system: string;
  input: unknown[];
  schemaName: string;
  schema: object;
  zod: ZodType<T>;
}

export interface CallWithRepairOpts {
  /**
   * Given a summary of the validation error, returns the replacement
   * `req.input` for the one repair call (e.g. the original input plus a
   * message describing what was wrong and asking the model to fix it).
   */
  onRepairInput: (errors: string) => unknown[];
}

/**
 * The one "call LLM, validate, repair-once-on-failure" behavior
 * AGENT_PROMPTS.md repeats per job type ("auto-repair once"): calls
 * `llm.json(req, ctx)`; on an `OUTPUT_INVALID` ProviderError (the error
 * MockLLMProvider / a real provider's `json()` already throws when the
 * response fails `req.zod`, per SKILL.md's provider interfaces block), it
 * calls `llm.json` exactly once more with `req.input` replaced by
 * `opts.onRepairInput(errorSummary)`. A second `OUTPUT_INVALID` failure
 * throws `ProviderError("OUTPUT_INVALID", ...)` -- never a third call.
 *
 * This wraps `llm.json`/`ProviderError`; it does not replace them, and it
 * does not duplicate `runWithProviders`' own single OUTPUT_INVALID retry
 * (that retry re-calls the same request unchanged on the next provider
 * attempt; this helper is the one place that actually rewrites the input
 * before the repair call).
 */
export async function callWithRepair<T>(
  llm: LLMProvider,
  req: LLMJsonRequest<T>,
  ctx: ProviderContext,
  opts: CallWithRepairOpts,
): Promise<T> {
  try {
    return await llm.json(req, ctx);
  } catch (err) {
    if (!(err instanceof ProviderError) || err.code !== "OUTPUT_INVALID") throw err;

    const repairedInput = opts.onRepairInput(err.message);
    try {
      return await llm.json({ ...req, input: repairedInput }, ctx);
    } catch (repairErr) {
      if (!(repairErr instanceof ProviderError) || repairErr.code !== "OUTPUT_INVALID") throw repairErr;
      throw new ProviderError(
        "OUTPUT_INVALID",
        `schema "${req.schemaName}" still invalid after one repair attempt: ${repairErr.message}`,
      );
    }
  }
}
