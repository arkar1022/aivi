import { notFound, redirect } from "next/navigation";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../auth";
import { requireProjectOwner } from "../../../../lib/requireProjectAccess";
import { SceneBoard } from "./SceneBoard";

/**
 * `/projects/:id/scenes` (ARCHITECTURE.md §4.1, §4.3, §5, §6.1 "review/edit
 * scenes"). Server component: session + `requireProjectOwner` gate
 * (matching `story/page.tsx`'s pattern), then a plain-field `select` (never
 * the full Prisma row -- no `Date`/`Decimal` fields cross the
 * server/client boundary this way) to hand `SceneBoard` a serializable
 * initial snapshot.
 */
export default async function ScenesPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  const { id: projectId } = await params;
  const access = await requireProjectOwner(projectId, session.user.id);
  if (!access.ok) {
    notFound();
  }

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      status: true,
      scenes: {
        select: {
          id: true,
          index: true,
          voiceover: true,
          imagePrompt: true,
          motionPrompt: true,
          durationSec: true,
          camera: true,
          onScreenText: true,
        },
        orderBy: { index: "asc" },
      },
    },
  });
  if (!project) {
    notFound();
  }

  return (
    <main>
      <h1>Scenes review</h1>
      <SceneBoard projectId={projectId} initialStatus={project.status} initialScenes={project.scenes} />
    </main>
  );
}
