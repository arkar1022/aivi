// Transcribed verbatim from SKILL.md's "Provider interfaces" code block.
export class ProviderError extends Error {
  constructor(
    public code:
      | "RATE_LIMITED"
      | "QUOTA_EXHAUSTED"
      | "PROVIDER_UNAVAILABLE"
      | "CREDENTIAL_UNAVAILABLE"
      | "AUTH_INVALID"
      | "SAFETY_BLOCKED"
      | "BAD_INPUT"
      | "CONTRACT_CHANGED"
      | "OUTPUT_INVALID"
      | "BUDGET_EXCEEDED"
      | "CANCELLED",
    message: string,
    public retryAfterSec?: number,
  ) {
    super(message);
  }
}
