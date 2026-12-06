import { randomUUID } from "node:crypto";
import { prisma } from "@storyreel/db";
import { encrypt } from "@storyreel/core/src/crypto";

/**
 * Boot-time env -> ProviderCredential seeding (ARCHITECTURE.md §8.1
 * "Credentials can also be seeded from env at boot (HF_TOKENS=tok1,tok2,
 * GEMINI_API_KEYS=..., FAL_KEYS=...) and are upserted into the table.").
 * Env var -> provider mapping per SKILL.md's env block; each comma-
 * separated value becomes one row, labelled `${provider}-${n}` (1-based),
 * e.g. GEMINI_API_KEYS=key1,key2 -> credentials labelled "gemini-1",
 * "gemini-2". Idempotent on (provider, label): re-running with the same
 * env updates the existing row's secretEnc instead of duplicating it —
 * there is no DB-level unique constraint on (provider, label) (out of
 * this task's Files: packages/db/prisma/schema.prisma), so this upsert is
 * a findFirst + create/update, safe at boot (single process, not run
 * concurrently with itself).
 */
const ENV_CREDENTIAL_SOURCES: { envVar: string; provider: string }[] = [
  { envVar: "GEMINI_API_KEYS", provider: "gemini" },
  { envVar: "FAL_KEYS", provider: "fal" },
  { envVar: "REPLICATE_TOKENS", provider: "replicate" },
  { envVar: "HF_TOKENS", provider: "hf_space" },
  { envVar: "AZURE_SPEECH_KEYS", provider: "azure_tts" },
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
): Promise<SeedResult[]> {
  if (!masterKey) {
    throw new Error("MASTER_KEY is required to seed ProviderCredential secrets from env");
  }

  const results: SeedResult[] = [];

  for (const { envVar, provider } of ENV_CREDENTIAL_SOURCES) {
    const secrets = splitEnvList(env[envVar]);
    for (const [index, secret] of secrets.entries()) {
      const label = `${provider}-${index + 1}`;
      const secretEnc = encrypt(secret, masterKey);

      const existing = await prisma.providerCredential.findFirst({ where: { provider, label } });
      if (existing) {
        await prisma.providerCredential.update({
          where: { id: existing.id },
          data: { secretEnc },
        });
        results.push({ provider, label, created: false });
      } else {
        await prisma.providerCredential.create({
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
          },
        });
        results.push({ provider, label, created: true });
      }
    }
  }

  return results;
}
