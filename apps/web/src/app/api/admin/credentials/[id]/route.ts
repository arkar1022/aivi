import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma, prisma } from "@storyreel/db";
import { encrypt } from "@storyreel/core/src/crypto";
import { auth } from "../../../../../auth";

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

const updateCredentialSchema = z.object({
  label: z.string().min(1).optional(),
  secret: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  maxConcurrency: z.number().int().positive().optional(),
  dailyLimit: z.number().int().positive().nullable().optional(),
  priority: z.number().int().optional(),
  meta: z.unknown().optional(),
});

/**
 * PATCH /api/admin/credentials/:id — edit + enable/disable (ARCHITECTURE.md
 * §8.1 admin actions "edit, enable/disable"). `secret` (plaintext) is
 * optional and, when present, is re-encrypted server-side; `secretEnc` is
 * never accepted from the client body, only ever produced here from
 * `encrypt()`.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (admin.error) return admin.error;

  const { id } = await params;
  const parsed = updateCredentialSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const { secret, meta, ...fields } = parsed.data;
  const data: Prisma.ProviderCredentialUpdateInput = { ...fields };
  if (meta !== undefined) data.meta = meta as never;

  if (secret) {
    const masterKey = process.env.MASTER_KEY;
    if (!masterKey) {
      return NextResponse.json({ error: "SERVER_MISCONFIGURED" }, { status: 500 });
    }
    data.secretEnc = encrypt(secret, masterKey);
  }

  try {
    const credential = await prisma.providerCredential.update({
      where: { id },
      data,
      select: CREDENTIAL_SELECT,
    });
    return NextResponse.json({ credential });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}

/** DELETE /api/admin/credentials/:id — ARCHITECTURE.md §8.1 admin action "delete". */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (admin.error) return admin.error;

  const { id } = await params;
  try {
    await prisma.providerCredential.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
