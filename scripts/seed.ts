/**
 * Local dev / smoke seed script (Task 7, `pnpm run seed`).
 *
 * Upserts one fixed-email admin user and one fixed-email normal user
 * (Auth.js's dev-stub Credentials provider authorizes by email only — see
 * `apps/web/src/auth.ts` — so these emails double as the "login" for local
 * testing), then calls Task 6's `seedProviderCredentialsFromEnv` to upsert
 * encrypted provider credentials from the current env (`OPENAI_API_KEY` or
 * `OPENAI_IMAGE_API_KEYS`, `FAL_KEYS`, `REPLICATE_TOKENS`, `HF_TOKENS`,
 * `AZURE_SPEECH_KEYS`).
 *
 * Idempotent: re-running updates the same two user rows (unique on email)
 * and the same credential rows (upserted by provider+label inside
 * `seedProviderCredentialsFromEnv`), never creates duplicates.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "@storyreel/db";
import { seedProviderCredentialsFromEnv } from "../apps/web/src/lib/credentialSeed";

export const SEED_ADMIN_EMAIL = "admin@storyreel.dev";
export const SEED_USER_EMAIL = "user@storyreel.dev";

async function upsertUser(email: string, role: "ADMIN" | "USER") {
  return prisma.user.upsert({
    where: { email },
    update: { role },
    create: { id: randomUUID(), email, role },
  });
}

async function main() {
  const admin = await upsertUser(SEED_ADMIN_EMAIL, "ADMIN");
  const user = await upsertUser(SEED_USER_EMAIL, "USER");
  console.log(`[seed] admin user: ${admin.email} (${admin.id})`);
  console.log(`[seed] normal user: ${user.email} (${user.id})`);

  const credentialResults = await seedProviderCredentialsFromEnv();
  if (credentialResults.length === 0) {
    console.log("[seed] no provider credential env vars set (OPENAI_API_KEY/OPENAI_IMAGE_API_KEYS/FAL_KEYS/REPLICATE_TOKENS/HF_TOKENS/AZURE_SPEECH_KEYS) — skipped");
  } else {
    for (const r of credentialResults) {
      console.log(`[seed] credential ${r.provider}/${r.label}: ${r.created ? "created" : "updated"}`);
    }
  }

  console.log("[seed] done");
}

// Guard so `scripts/smoke-m1.ts` can import SEED_ADMIN_EMAIL/SEED_USER_EMAIL
// without re-running the seed as a side effect of the import.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (isEntryPoint) {
  main()
    .catch((err) => {
      console.error("[seed] failed:", err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
