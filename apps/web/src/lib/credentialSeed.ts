import { randomUUID } from "node:crypto";
import { prisma, type PrismaClient } from "@storyreel/db";
import { encrypt } from "@storyreel/core/src/crypto";
import { DEFAULT_HF_SPACE_ID } from "@storyreel/core";

/**
 * Boot-time env -> ProviderCredential seeding (ARCHITECTURE.md §8.1
 * "Credentials can also be seeded from env (OPENAI_IMAGE_API_KEYS=...,
 * OPENAI_API_KEY fallback, HF_TOKENS=tok1,tok2, FAL_KEYS=...) and are upserted into the table.").
 * Env var -> provider mapping per SKILL.md's env block; each comma-
 * separated value becomes one row, labelled `${provider}-${n}` (1-based),
 * e.g. OPENAI_IMAGE_API_KEYS=key1,key2 -> credentials labelled "openai-1",
 * "openai-2". Idempotent on (provider, label): re-running with the same
 * env updates the existing row's secretEnc instead of duplicating it —
 * there is no DB-level unique constraint on (provider, label) (out of
 * this task's Files: packages/db/prisma/schema.prisma), so this upsert is
 * a findFirst + create/update, safe at boot (single process, not run
 * concurrently with itself).
 */
const ENV_CREDENTIAL_SOURCES: { envVar: string; provider: string }[] = [
  { envVar: "OPENAI_IMAGE_API_KEYS", provider: "openai" },
  { envVar: "FAL_KEYS", provider: "fal" },
  { envVar: "REPLICATE_TOKENS", provider: "replicate" },
  { envVar: "HF_TOKENS", provider: "hf_space" },
  { envVar: "AZURE_SPEECH_KEYS", provider: "azure_tts" },
  { envVar: "META_MUSE_API_KEY", provider: "meta_muse" },
];

function splitEnvList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

export interface SeedResult {
  provider: string;
  label: string;
  created: boolean;
}

/**
 * Reads `env` (defaults to `process.env`), upserts one ProviderCredential
 * row per secret found, and returns what it did. `masterKey` defaults to
 * `env.MASTER_KEY` — callers in tests can pass a fixture key without
 * mutating process.env.
 */
export async function seedProviderCredentialsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  masterKey: string | undefined = env.MASTER_KEY,
  db: Pick<PrismaClient, "providerCredential"> = prisma,
): Promise<SeedResult[]> {
  if (!masterKey) {
    throw new Error("MASTER_KEY is required to seed ProviderCredential secrets from env");
  }

  const results: SeedResult[] = [];

  for (const { envVar, provider } of ENV_CREDENTIAL_SOURCES) {
    // Reuse the existing single OpenAI key for images unless a separate
    // image-key pool is configured. This keeps one-key local setups simple
    // while allowing dedicated image credentials or a multi-key pool.
    const configuredKeys = splitEnvList(env[envVar]);
    const secrets =
      configuredKeys.length > 0
        ? configuredKeys
        : envVar === "OPENAI_IMAGE_API_KEYS"
          ? splitEnvList(env.OPENAI_API_KEY)
          : [];
    for (const [index, secret] of secrets.entries()) {
      const label = `${provider}-${index + 1}`;
      const secretEnc = encrypt(secret, masterKey);
      const meta = provider === "hf_space"
        ? { spaceId: env.HF_SPACE_ID?.trim() || DEFAULT_HF_SPACE_ID }
        : undefined;

      const existing = await db.providerCredential.findFirst({ where: { provider, label } });
      if (existing) {
        await db.providerCredential.update({
          where: { id: existing.id },
          data: { secretEnc, ...(meta ? { meta } : {}) },
        });
        results.push({ provider, label, created: false });
      } else {
        await db.providerCredential.create({
          data: {
            id: randomUUID(),
            provider,
            label,
            secretEnc,
            enabled: true,
            status: "HEALTHY",
            maxConcurrency: 1,
            inFlight: 0,
            usedToday: 0,
            priority: 100,
            ...(meta ? { meta } : {}),
          },
        });
        results.push({ provider, label, created: true });
      }
    }
  }

  return results;
}
