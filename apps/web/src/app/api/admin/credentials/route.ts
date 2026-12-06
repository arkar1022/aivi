import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { encrypt } from "@storyreel/core/src/crypto";
import { auth } from "../../../../auth";

/**
 * Admin-only ProviderCredential CRUD (ARCHITECTURE.md §8.1 "Admin UI:
 * table of credentials ... actions: add, edit, test now, enable/disable,
 * delete. Secrets are write-only (never shown back)."; §12 "decrypted
 * only inside workers; never sent to the browser"). Every handler in this
 * route tree checks `session.user.role === "ADMIN"` (401 if no session,
 * 403 if not an admin) and every response is built with `select` that
 * omits `secretEnc` entirely — unlike Task 5's routes, which only check
 * session-exists (see this task's brief).
 */

const CREDENTIAL_SELECT = {
  id: true,
  provider: true,
  label: true,
  enabled: true,
  status: true,
  cooldownUntil: true,
  quotaResetAt: true,
  maxConcurrency: true,
  inFlight: true,
  dailyLimit: true,
  usedToday: true,
  priority: true,
  lastError: true,
  lastCheckedAt: true,
  meta: true,
} as const;

async function requireAdmin() {
  const session = await auth();
  if (!session?.user?.id) {
    return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  }
  if ((session.user as { role?: string }).role !== "ADMIN") {
    return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) } as const;
  }
  return { session } as const;
}

const createCredentialSchema = z.object({
  provider: z.string().min(1),
  label: z.string().min(1),
  secret: z.string().min(1),
  enabled: z.boolean().optional(),
  maxConcurrency: z.number().int().positive().optional(),
  dailyLimit: z.number().int().positive().nullable().optional(),
  priority: z.number().int().optional(),
  meta: z.unknown().optional(),
});

export async function GET() {
  const admin = await requireAdmin();
  if (admin.error) return admin.error;

  const credentials = await prisma.providerCredential.findMany({
    select: CREDENTIAL_SELECT,
    orderBy: [{ priority: "asc" }, { label: "asc" }],
  });
  return NextResponse.json({ credentials });
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (admin.error) return admin.error;

  const parsed = createCredentialSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const masterKey = process.env.MASTER_KEY;
  if (!masterKey) {
    return NextResponse.json({ error: "SERVER_MISCONFIGURED" }, { status: 500 });
  }

  const { secret, ...fields } = parsed.data;
  const secretEnc = encrypt(secret, masterKey);

  const credential = await prisma.providerCredential.create({
    data: {
      id: randomUUID(),
      provider: fields.provider,
      label: fields.label,
      secretEnc,
      enabled: fields.enabled ?? true,
      status: "HEALTHY",
      maxConcurrency: fields.maxConcurrency ?? 1,
      inFlight: 0,
      dailyLimit: fields.dailyLimit ?? null,
      usedToday: 0,
      priority: fields.priority ?? 100,
      meta: fields.meta === undefined ? undefined : (fields.meta as never),
    },
    select: CREDENTIAL_SELECT,
  });

  return NextResponse.json({ credential }, { status: 201 });
}
