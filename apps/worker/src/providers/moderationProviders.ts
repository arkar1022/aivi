import { MockModerationProvider, OpenAIModerationProvider, type ModerationProvider } from "@storyreel/core";

export interface ModerationProviderDeps {
  /** Test seam: swap in a fake `ModerationProvider` instead of constructing
   * the real `OpenAIModerationProvider` (and never touching the `openai`
   * SDK or the network). Also doubles as the `MOCK_PROVIDERS=true` override
   * hook the brief calls for (a test forcing a flagged mock response). */
  createProvider?: () => ModerationProvider;
  /** Raw `OPENAI_API_KEY` env value. Defaults to `process.env.OPENAI_API_KEY`. */
  apiKey?: string;
}

/**
 * `MOCK_PROVIDERS=true` -- the gate every other `apps/worker/src/providers/*`
 * dispatcher already uses -- returns a fixture `MockModerationProvider` (or
 * `deps.createProvider()`'s override, so a test can force a flagged
 * response without flipping `MOCK_PROVIDERS` or touching the network).
 * Otherwise constructs the real `OpenAIModerationProvider` from
 * `OPENAI_API_KEY`.
 *
 * Deliberately simpler than `getImageProviders`/`getTTSProviders`/
 * `getVideoProviders`: no `CredentialScheduler` lease, no `ProviderCredential`
 * row, no `MASTER_KEY` decryption, no fallback ladder. Moderation is a
 * single safety-check call against one API key from an env var, not a paid
 * generation call that needs per-credential capacity/cooldown/quota
 * tracking or a provider fallback order -- the scheduler/credential-row
 * machinery every other provider type needs here would be unrequested
 * complexity for a materially simpler surface.
 */
export function getModerationProvider(deps: ModerationProviderDeps = {}): ModerationProvider {
  if (process.env.MOCK_PROVIDERS === "true") {
    return deps.createProvider ? deps.createProvider() : new MockModerationProvider();
  }

  if (deps.createProvider) {
    return deps.createProvider();
  }

  const apiKey = deps.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is required to construct the real moderation provider when MOCK_PROVIDERS is not true");
  }

  return new OpenAIModerationProvider({ apiKey });
}
