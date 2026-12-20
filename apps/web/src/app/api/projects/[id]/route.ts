import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma, prisma } from "@storyreel/db";
import { auth } from "../../../../auth";
import { requireProjectOwner } from "../../../../lib/requireProjectAccess";
import { createProjectInputSchema } from "../route";

/**
 * GET /api/projects/:id (ARCHITECTURE.md §11 "full state"): the project
 * row plus its characters, scenes and reference images, for the review/
 * edit screens (§5, §6.1) to render without a second round trip.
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

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { characters: true, objects: { orderBy: { order: "asc" } }, scenes: true, references: true },
  });

  const storyPlanJobs = await prisma.job.findMany({
    where: { projectId, type: "STORY_PLAN" },
    select: {
      id: true,
      status: true,
      attempt: true,
      maxAttempts: true,
      errorCode: true,
      errorMessage: true,
      startedAt: true,
      finishedAt: true,
    },
    orderBy: { finishedAt: "desc" },
  });
  const storyPlanJob = storyPlanJobs.find((job) => job.status === "QUEUED" || job.status === "RUNNING") ?? storyPlanJobs[0] ?? null;

  return NextResponse.json({ project, storyPlanJob });
}

/**
 * PATCH /api/projects/:id: update setup-step fields (same subset `POST
 * /api/projects` accepts, all optional here) with an optimistic lock on
 * `version` (ARCHITECTURE.md §5's `version` column). The caller must send
 * back the `version` it last read; a `prisma.project.update` whose `where`
 * clause (id + that version) no longer matches a row -- because another
 * update already incremented it -- throws Prisma's `P2025` ("record not
 * found"), mapped below to 409 VERSION_CONFLICT rather than a generic 404.
 */
const patchBodySchema = createProjectInputSchema.partial().extend({
  version: z.number().int(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: access.status });
  }

  const parsed = patchBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const { version, ...fields } = parsed.data;

  try {
    const project = await prisma.project.update({
      where: { id: projectId, version },
      data: { ...fields, version: { increment: 1 } },
    });
    return NextResponse.json({ project });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return NextResponse.json({ error: "VERSION_CONFLICT" }, { status: 409 });
    }
    throw err;
  }
}
