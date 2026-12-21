export interface ApiErrorDetails {
  error?: string;
  reason?: string;
  message?: string;
  provider?: string;
  model?: string;
  activePipelines?: number;
  limit?: number;
  retryAfterSeconds?: number;
}

export function describeApiError(data: ApiErrorDetails | null | undefined, statusCode: number): string {
  if (!data) return `The request failed (HTTP ${statusCode}). Please try again.`;
  if (data.error === "RATE_LIMITED" && data.reason === "concurrent_pipelines") {
    const active = data.activePipelines;
    const limit = data.limit;
    const count = active !== undefined && limit !== undefined ? `${active} of ${limit} project generation slots are occupied. ` : "";
    const wait = data.retryAfterSeconds ? ` We’ll retry in ${data.retryAfterSeconds} seconds.` : " Try again when a current generation finishes.";
    return `${count}This is StoryReel’s simultaneous-project limit, not an OpenAI token or image-credit limit.${wait}`;
  }
  if (data.error === "RATE_LIMITED" && data.reason === "projects_per_day") {
    return data.message ?? "The daily project-creation limit has been reached. Try again after the daily reset.";
  }
  if (data.error === "RATE_LIMITED") {
    return data.message ?? "A temporary request-rate limit was reached. StoryReel will retry after the provider’s cooldown; this does not mean the image quota or API balance is exhausted.";
  }
  if (data.error === "BUDGET_EXCEEDED") {
    return "This project reached its spending limit. Increase its budget before starting more generations.";
  }
  if (data.error === "QUOTA_EXHAUSTED") {
    return data.message ?? "The selected provider account has no remaining quota for this type of generation. Add another credential or wait for its quota reset.";
  }
  if (data.error === "AUTH_INVALID") {
    return data.message ?? "The saved provider credential was rejected. Replace or recheck that credential in Credentials.";
  }
  return data.message ?? data.error ?? `The request failed (HTTP ${statusCode}). Please try again.`;
}

export function describeProviderFailure(
  stage: "image" | "character image" | "voiceover" | "motion clip" | "story" | "scene script",
  code: string | undefined,
  message: string | undefined,
  retryAfterSec?: number,
): string {
  const providerText = message?.trim();
  if (code === "QUOTA_EXHAUSTED") {
    const resource = stage === "image" || stage === "character image" ? "Image-generation" : stage === "voiceover" ? "Voice" : stage === "motion clip" ? "Video-generation" : "Provider";
    return `${resource} quota is exhausted${providerText ? `: ${providerText}` : "."} Add a credential with remaining ${resource.toLowerCase()} quota or wait for the provider’s quota reset. A short request-rate cooldown will not restore exhausted quota.`;
  }
  if (code === "RATE_LIMITED") {
    const delay = retryAfterSec ? ` The provider requested a ${retryAfterSec}-second wait.` : " The system already retried with backoff; wait about 30 seconds before retrying.";
    return `${stage} request rate limit reached${providerText ? `: ${providerText}` : "."}${delay}`;
  }
  if (code === "AUTH_INVALID") {
    return `${stage} failed because the provider rejected its saved credential${providerText ? `: ${providerText}` : ". Replace or recheck it under Credentials."}`;
  }
  if (code === "PROVIDER_UNAVAILABLE") {
    return `${stage} provider is temporarily unavailable${providerText ? `: ${providerText}` : ". Retry in a little while."}`;
  }
  if (code === "BUDGET_EXCEEDED") {
    return `The project budget stopped ${stage} generation. Increase the project budget before retrying.`;
  }
  return providerText || `${stage} generation failed${code ? ` (${code})` : ""}. Retry the item or check Credentials.`;
}
