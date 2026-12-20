import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../auth";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

const patchBodySchema = z.object({ name: z.string(), description: z.string(), imagePrompt: z.string(), visualAnchor: z.string() }).partial();

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; oid: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const { id: projectId, oid } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  const parsed = patchBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  try {
    const object = await prisma.storyObject.update({ where: { id: oid, projectId }, data: parsed.data });
    return NextResponse.json({ object });
  } catch {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
}
