import { NextResponse } from "next/server";
import { auth } from "../auth";

/**
 * Shared admin-role gate (ARCHITECTURE.md §8.1 admin actions). Extracted
 * from four previously-duplicated copies (`admin/credentials/route.ts`,
 * `[id]/route.ts`, `[id]/test/route.ts`, and `admin/credentials/page.tsx`)
 * so a future change to the admin rule only needs one edit. Behavior is
 * unchanged: 401 when there is no session, 403 when the session's role is
 * not ADMIN.
 */
export async function requireAdmin() {
  const session = await auth();
  if (!session?.user?.id) {
    return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  }
  if ((session.user as { role?: string }).role !== "ADMIN") {
    return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) } as const;
  }
  return { session } as const;
}
