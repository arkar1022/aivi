import { prisma, type Project } from "@storyreel/db";

/**
 * Shared project-ownership check for the per-project routes
 * (`references`, `story/generate`, `events`). Each of those routes
 * previously only checked that a session existed and that the project row
 * existed by id, never that the project belonged to the caller — any
 * authenticated user could act on any other user's project by knowing its
 * id. This centralizes the Prisma lookup + ownership check in one place so
 * all three routes return the same, correct result.
 *
 * Returns 404 (never 403) both when the project does not exist and when it
 * belongs to a different user, so a caller cannot distinguish "not found"
 * from "not yours" and cannot probe for the existence of other users'
 * projects.
 */
export type ProjectAccessResult =
  | { ok: true; project: Project }
  | { ok: false; status: 404 };

export async function requireProjectOwner(
  projectId: string,
  userId: string,
): Promise<ProjectAccessResult> {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project || project.userId !== userId) {
    return { ok: false, status: 404 };
  }
  return { ok: true, project };
}
