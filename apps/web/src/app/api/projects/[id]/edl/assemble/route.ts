import { NextRequest, NextResponse } from "next/server";
import { Prisma, prisma } from "@storyreel/db";
import { assembleEdl } from "@storyreel/core";
import type { Scene, Asset } from "@storyreel/core";
import type { EdlSceneInput } from "@storyreel/core/src/pipeline/assembleEdl";
import { auth } from "../../../../../../auth";
import { requireProjectOwner } from "../../../../../../lib/requireProjectAccess";

/**
 * POST /api/projects/:id/edl/assemble (ARCHITECTURE.md §4.7 ASSEMBLE_EDL):
 * loads the project's own scenes + assets, runs the pure `assembleEdl`
 * (packages/core/src/pipeline/assembleEdl.ts, built in Task 1) against
 * them, and persists the result onto `Project.edl` with the same
 * optimistic-locking pattern as the sibling `PATCH /api/projects/:id`
 * (`route.ts`): a concurrent assemble/save from another tab 409s instead
 * of silently clobbering it.
 *
 * `assembleEdl` only reads a handful of fields off each `Scene`/`Asset`
 * (index/id/voiceover/selected*Id, id/sceneId/kind/durationSec) but its
 * signature wants the full `Scene`/`Asset` shape (packages/core/src/
 * schemas/scene.ts, asset.ts). Three Scene fields (`act`, `shotType`,
 * `mood`) and two Asset fields (`costUsd`, `params`) don't structurally
 * match the zod schema's type (nullable vs required, and Prisma's
 * `Decimal`/`Prisma.JsonValue` vs the schema's plain `number`/`JsonValue`)
 * -- mapped below with innocuous defaults for the unused Scene fields,
 * Decimal -> number for `costUsd`, and a type-only cast for `params`
 * (Prisma's own JSON type is structurally wider, not actually
 * incompatible data).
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

  const project = access.project;

  const [sceneRows, assetRows] = await Promise.all([
    prisma.scene.findMany({
      where: { projectId },
      include: { subClips: { select: { order: true, selectedClipId: true }, orderBy: { order: "asc" } } },
    }),
    prisma.asset.findMany({ where: { projectId } }),
  ]);

  const scenes: EdlSceneInput[] = sceneRows.map((s) => ({
    ...s,
    act: s.act ?? 0,
    shotType: (s.shotType ?? "medium") as Scene["shotType"],
    mood: s.mood ?? "",
  }));

  const assets: Asset[] = assetRows.map((a) => ({
    ...a,
    params: a.params as Asset["params"],
    costUsd: a.costUsd == null ? null : Number(a.costUsd),
  }));

  const { edl, warnings } = assembleEdl({ layout: project.layout }, scenes, assets);

  try {
    const updated = await prisma.project.update({
      where: { id: projectId, version: project.version },
      data: { edl, version: { increment: 1 } },
    });
    return NextResponse.json({ edl, version: updated.version, warnings });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return NextResponse.json({ error: "VERSION_CONFLICT" }, { status: 409 });
    }
    throw err;
  }
}
