import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../auth";
import { requireProjectOwner } from "../../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/characters/:cid/lock (ARCHITECTURE.md §5
 * `Character.lockedAssetId`; this task's Goal: "sets
 * `Character.lockedAssetId`"). Sibling of the `[cid]/route.ts` PATCH --
 * same `requireProjectOwner` against the route's own `:id`, then a
 * `where: { id: cid, projectId }` update so a `cid` from another project
 * 404s the same way.
 *
 * The posted `assetId` is never trusted at face value: it must resolve to
 * an `Asset` row that actually belongs to *this* character (same
 * "don't trust a foreign id" pattern the nested-resource routes already
 * use), so a caller can't lock a character onto another character's --
 * or another project's -- generated take just by guessing/enumerating an
 * asset id. A mismatch 404s, matching the existing cross-user shape.
 */
const bodySchema = z.object({
  assetId: z.string(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; cid: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId, cid: characterId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const asset = await prisma.asset.findFirst({
    where: { id: parsed.data.assetId, characterId },
  });
  if (!asset) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  try {
    const character = await prisma.character.update({
      where: { id: characterId, projectId },
      data: { lockedAssetId: parsed.data.assetId },
    });
    return NextResponse.json({ character });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
