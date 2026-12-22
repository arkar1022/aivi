import { NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { edlSchema } from "@storyreel/core";
import { auth } from "../../../../../../../auth";
import { requireProjectOwner } from "../../../../../../../lib/requireProjectAccess";

/** The editor's music panel polls the exact job returned by Generate, mirroring characters/jobs/[jobId]'s pattern. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; jobId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });

  const { id: projectId, jobId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });

  const job = await prisma.job.findFirst({
    where: { id: jobId, projectId, type: "MUSIC_CUE" },
    select: { id: true, status: true, errorCode: true },
  });
  if (!job) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

  if (job.status !== "SUCCEEDED") {
    return NextResponse.json({ ...job, music: null }, { headers: { "Cache-Control": "no-store" } });
  }

  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { edl: true } });
  const parsed = edlSchema.safeParse(project?.edl);
  const music = parsed.success ? parsed.data.tracks.music[0] ?? null : null;

  return NextResponse.json({ ...job, music }, { headers: { "Cache-Control": "no-store" } });
}
