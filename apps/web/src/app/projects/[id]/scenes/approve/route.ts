import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { requireProjectOwner } from "../../../../../lib/requireProjectAccess";

/**
 * POST /projects/:id/scenes/approve -- "Approve scenes" (task-07's Goal:
 * `... sets status="SCENES_READY"`). Lives beside `scenes/page.tsx`'s own
 * route tree, same placement as task-06's `story/approve/route.ts` (no
 * API-side Files-allowed path was given for this action, "owner's choice"
 * per the brief). Unlike `story/approve`, M2 has no further job to enqueue
 * once scenes are approved (no scene-image/clip generation exists before
 * M3), so this only flips `status`.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const project = await prisma.project.update({
    where: { id: projectId },
    data: { status: "SCENES_READY" },
  });

  return NextResponse.json({ project });
}
