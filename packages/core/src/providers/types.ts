import type { ZodType } from "zod";
import type { ProviderCredential } from "../schemas";

// DecryptedCredential and Logger are supporting types the SKILL.md block
// references but does not itself define; shaped from ARCHITECTURE.md §12
// (secrets decrypted only in workers, never returned to the browser).
export type DecryptedCredential = Omit<ProviderCredential, "secretEnc"> & {
  secret: string;
};

export interface Logger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

// Transcribed verbatim from SKILL.md's "Provider interfaces" code block.
export interface ProviderContext {
  credential: DecryptedCredential;
  signal: AbortSignal;
  log: Logger;
}

export interface ImageProvider {
  id: string; // "openai-image"
  generate(
    req: {
      prompt: string;
      refs: { label: string; mime: string; data: Buffer; kind?: "character" | "object" }[];
      aspectRatio: "16:9" | "9:16" | "1:1";
      size?: "1K" | "2K";
      seed?: number;
    },
    ctx: ProviderContext,
  ): Promise<{ image: Buffer; mime: string; meta: Record<string, unknown>; costUsd?: number }>;
}

export interface VideoProvider {
  id: string; // "fal" | "replicate" | "hf_space"
  sizes: Record<"landscape" | "portrait" | "square", { w: number; h: number }>;
  generate(
    req: {
      image: Buffer;
      prompt: string;
      negativePrompt: string;
      durationSec: number;
      steps?: number;
      seed?: number;
    },
    ctx: ProviderContext,
  ): Promise<{ video: Buffer; seed?: number; meta: Record<string, unknown>; costUsd?: number }>;
  checkContract?(ctx: ProviderContext): Promise<void>; // throws CONTRACT_CHANGED
  /** Optional account-level HF ZeroGPU allowance check. */
  checkQuota?(): Promise<{
    base: number;
    current: number;
    resetsAt: string | null;
    runs?: { used: number; limit: number; remaining: number; resetsAt: string | null };
  } | null>;
}

export interface TTSProvider {
  id: string; // "azure" | "edge"
  synthesize(
    req: { text: string; voice: string; ratePercent: number; format: "wav" | "mp3" },
    ctx: ProviderContext,
  ): Promise<{ audio: Buffer; durationSec: number; words: { text: string; start: number; end: number }[] }>;
}

export interface LLMProvider {
  id: string; // "openai"
  json<T>(
    req: { system: string; input: unknown[]; schemaName: string; schema: object; zod: ZodType<T> },
    ctx: ProviderContext,
  ): Promise<T>;
}

/**
 * ARCHITECTURE.md §12: run user brief + prompts through OpenAI moderation
 * before generation. Not in SKILL.md's "Provider interfaces" block (added
 * for M8 hardening) -- deliberately deviates from the other provider
 * interfaces' `ctx: ProviderContext` second argument: moderation is a single
 * safety-check API call keyed off `OPENAI_API_KEY` (an env var), never a
 * `ProviderCredential` row, so it needs no `credential`/`signal` to acquire
 * a scheduler lease against and no `AbortSignal` a caller has to thread in.
 * It keeps `log: Logger` (every provider call still deserves the same
 * debug/info/warn/error hook), named directly rather than wrapped in
 * `ProviderContext` since that type's other two fields don't apply here.
 */
export interface ModerationProvider {
  id: string; // "openai-moderation"
  checkText(text: string, ctx: { log: Logger }): Promise<{ flagged: boolean; categories: string[] }>;
}

export { ProviderError } from "./ProviderError";
