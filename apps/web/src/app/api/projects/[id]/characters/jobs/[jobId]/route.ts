import { NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../../../auth";
import { requireProjectOwner } from "../../../../../../../lib/requireProjectAccess";

/** The board polls the exact job returned by Generate, so progress stays tied to one character. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; jobId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });

  const { id: projectId, jobId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });

  const job = await prisma.job.findFirst({
    where: { id: jobId, projectId, type: "CHARACTER_IMAGE" },
    select: { id: true, status: true, errorCode: true },
  });
  if (!job) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

  return NextResponse.json(job, { headers: { "Cache-Control": "no-store" } });
}
