import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma, prisma } from "@storyreel/db";
import { edlSchema } from "@storyreel/core";
import { auth } from "../../../../../auth";
import { requireProjectOwner } from "../../../../../lib/requireProjectAccess";

/**
 * PUT /api/projects/:id/edl (ARCHITECTURE.md §11 "save editor state"):
 * saves a client-edited EDL verbatim -- no reassembly, unlike the sibling
 * `POST /edl/assemble` route. Same optimistic-locking pattern as `PATCH
 * /api/projects/:id` (`../route.ts`): body carries `version`, and a
 * `prisma.project.update` whose `where` no longer matches (another save
 * already incremented it) throws Prisma's P2025, mapped to 409
 * VERSION_CONFLICT.
 */
const putBodySchema = z.object({
  edl: edlSchema,
  version: z.number().int(),
});

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const parsed = putBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const { edl, version } = parsed.data;

  try {
    const project = await prisma.project.update({
      where: { id: projectId, version },
      data: { edl, version: { increment: 1 } },
    });
    return NextResponse.json({ project });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return NextResponse.json({ error: "VERSION_CONFLICT" }, { status: 409 });
    }
    throw err;
  }
}
