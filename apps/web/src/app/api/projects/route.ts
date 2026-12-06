import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { projectSchema } from "@storyreel/core";
import { prisma } from "@storyreel/db";
import { auth } from "../../../auth";

/**
 * POST /api/projects (ARCHITECTURE.md §11 "create (setup)"). Body is the
 * setup-step subset of §3.1's fields; `projectSchema` (Task 1,
 * @storyreel/core) is the full persisted-row shape, so the create input
 * is that schema minus server-assigned fields (id/userId/status/story/edl/
 * version/createdAt/updatedAt).
 */
export const createProjectInputSchema = projectSchema
  .omit({
    id: true,
    userId: true,
    status: true,
    story: true,
    edl: true,
    version: true,
    createdAt: true,
    updatedAt: true,
  })
  .partial({
    stylePreset: true,
    tone: true,
    characterNotes: true,
    language: true,
    voiceId: true,
    speechRate: true,
    budgetCapUsd: true,
  });

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = createProjectInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "VALIDATION_ERROR", issues: parsed.error.issues }, { status: 400 });
  }

  const project = await prisma.project.create({
    data: {
      id: randomUUID(),
      userId: session.user.id,
      status: "DRAFT",
      ...parsed.data,
    },
  });

  return NextResponse.json({ project }, { status: 201 });
}
