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
  id: string; // "gemini"
  generate(
    req: {
      prompt: string;
      refs: { label: string; mime: string; data: Buffer }[];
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

export { ProviderError } from "./ProviderError";
