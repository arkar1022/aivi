import { notFound, redirect } from "next/navigation";
import { prisma } from "@storyreel/db";
import { auth } from "../../../../auth";
import { requireProjectOwner } from "../../../../lib/requireProjectAccess";
import { StoryReview } from "./StoryReview";

/**
 * `/projects/:id/story` (ARCHITECTURE.md §4.1, §4.3, §5, §6.1 "review/edit
 * story + characters"). Server component: session + `requireProjectOwner`
 * gate (matching `admin/credentials/page.tsx`'s / `projects/new/page.tsx`'s
 * pattern), then a plain-field `select` (never the full Prisma row — no
 * `Date`/`Decimal` fields cross the server/client boundary this way) to
 * hand `StoryReview` a serializable initial snapshot. `StoryReview` itself
 * re-fetches `GET /api/projects/:id` on SSE `SUCCEEDED`/`FAILED` messages,
 * so this initial snapshot only has to be correct for first paint.
 */
export default async function StoryPage({ params }: { params: Promise<{ id: string }> }) {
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
      story: true,
      characters: {
        select: {
          id: true,
          slug: true,
          name: true,
          description: true,
          imagePrompt: true,
          visualAnchor: true,
          order: true,
        },
        orderBy: { order: "asc" },
      },
      objects: {
        select: { id: true, slug: true, name: true, kind: true, description: true, imagePrompt: true, visualAnchor: true, order: true },
        orderBy: { order: "asc" },
      },
    },
  });
  if (!project) {
    notFound();
  }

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

  return (
    <main>
      <h1>Story review</h1>
      <StoryReview
        projectId={projectId}
        initialStatus={project.status}
        initialStory={project.story as Record<string, unknown> | null}
        initialCharacters={project.characters}
        initialObjects={project.objects}
        initialStoryJob={storyPlanJob}
      />
    </main>
  );
}
