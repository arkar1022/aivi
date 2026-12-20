import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../auth";
import { requireProjectOwner } from "../../../../../../../lib/requireProjectAccess";

const bodySchema = z.object({ assetId: z.string() });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; oid: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const { id: projectId, oid } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  const asset = await prisma.asset.findFirst({ where: { id: parsed.data.assetId, objectId: oid, projectId } });
  if (!asset) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  try {
    const object = await prisma.storyObject.update({ where: { id: oid, projectId }, data: { lockedAssetId: parsed.data.assetId } });
    return NextResponse.json({ object });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
