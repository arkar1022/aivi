import { NextRequest, NextResponse } from "next/server";
import { estimateProject } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../../auth";
import { requireProjectOwner } from "../../../../../lib/requireProjectAccess";

/**
 * GET /api/projects/:id/estimate (ARCHITECTURE.md §13): cost/time estimate
 * shown before generation. Counts real `Character`/`Scene` rows when they
 * exist; before SCENE_SCRIPT has run there are no `Scene` rows yet, so
 * `sceneCount` falls back to `Math.ceil(project.targetSeconds / 5)` (§13's
 * own "per scene (5s)" unit) -- this keeps the estimate useful on the setup
 * wizard, before any scenes have been generated.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const [characterCount, sceneCount] = await Promise.all([
    prisma.character.count({ where: { projectId } }),
    prisma.scene.count({ where: { projectId } }),
  ]);

  const effectiveSceneCount = sceneCount > 0 ? sceneCount : Math.ceil(access.project.targetSeconds / 5);

  const result = estimateProject({ sceneCount: effectiveSceneCount, characterCount });
  return NextResponse.json(result);
}
