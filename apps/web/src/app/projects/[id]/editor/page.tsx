import { notFound, redirect } from "next/navigation";
import { prisma } from "@storyreel/db";
import { edlSchema } from "@storyreel/core";
import { auth } from "../../../../auth";
import { requireProjectOwner } from "../../../../lib/requireProjectAccess";
import { EditorBoard } from "./EditorBoard";

/**
 * `/projects/:id/editor` (ARCHITECTURE.md §9 "Editor & EDL" -- reorder,
 * trim, preview). Server component: same session + `requireProjectOwner`
 * gate, then plain-field `select`s, as `scenes/page.tsx`. `project.edl` is
 * a `Json?` column (Task 2's `edl`/`edl/assemble` routes) -- parsed
 * through `edlSchema` here rather than handed to the client as untyped
 * `Json`, so `EditorBoard` gets `Edl | null`, never `unknown`. A stored
 * value that fails the schema (shouldn't happen -- both writers validate
 * before persisting) is treated as "no EDL yet" rather than thrown, so a
 * corrupt row degrades to the "Assemble timeline" empty state instead of
 * 500ing the page.
 */
export default async function EditorPage({ params }: { params: Promise<{ id: string }> }) {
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
      edl: true,
      version: true,
      layout: true,
    },
  });
  if (!project) {
    notFound();
  }

  const [scenes, assets] = await Promise.all([
    prisma.scene.findMany({
      where: { projectId },
      select: { id: true, index: true, durationSec: true },
      orderBy: { index: "asc" },
    }),
    prisma.asset.findMany({
      where: { projectId },
      select: { id: true, kind: true, durationSec: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);

  const parsedEdl = edlSchema.safeParse(project.edl);

  return (
    <main className="editor-page">
      <div className="editor-page-heading">
        <div>
          <p className="editor-eyebrow">STORYREEL STUDIO</p>
          <h1>Video editor</h1>
        </div>
        <span className="editor-project-label">Project · {projectId.slice(0, 8)}</span>
      </div>
      <EditorBoard
        projectId={projectId}
        initialEdl={parsedEdl.success ? parsedEdl.data : null}
        initialVersion={project.version}
        layout={project.layout}
        scenes={scenes}
        assets={assets.map((asset) => ({ ...asset, createdAt: asset.createdAt.toISOString() }))}
      />
    </main>
  );
}
