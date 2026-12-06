import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { requireProjectOwner } from "../../../../../lib/requireProjectAccess";
import { POST as generateScenes } from "../../../../api/projects/[id]/scenes/generate/route";

/**
 * POST /projects/:id/story/approve — "Approve characters" (task-06's Change
 * line: "sets `status="CHARACTERS_READY"` and triggers `POST
 * /api/projects/:id/scenes/generate`, in one request"). Not under `/api` —
 * it lives in `story/page.tsx`'s own route tree per the brief's "a route
 * handler ... in story/page.tsx's own tree, owner's choice" (no new Files
 * Allowed path was given for an API route, so this stays beside the page
 * it serves rather than under `app/api`).
 *
 * Reuses the existing `scenes/generate` POST handler directly (same
 * idempotency-key enqueue Task 4 built) instead of re-implementing the
 * enqueue here or doing a second HTTP round trip to it.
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

  await prisma.project.update({
    where: { id: projectId },
    data: { status: "CHARACTERS_READY" },
  });

  return generateScenes(req, { params: Promise.resolve({ id: projectId }) });
}
