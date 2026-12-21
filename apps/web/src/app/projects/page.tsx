import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@storyreel/db";
import { auth } from "../../auth";

function projectHref(status: string, id: string, sceneCount: number): string {
  if (status === "EDITING" || status === "EXPORTED") return `/projects/${id}/editor`;
  if (status === "SCENES_READY" || status === "GENERATING" || (status === "FAILED" && sceneCount > 0)) {
    return `/projects/${id}/scenes`;
  }
  if (status === "CHARACTERS_READY") return `/projects/${id}/characters`;
  return `/projects/${id}/story`;
}

function statusLabel(status: string): string {
  return status.replaceAll("_", " ").toLowerCase().replace(/^./, (letter) => letter.toUpperCase());
}

export default async function ProjectsPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/api/auth/signin?callbackUrl=%2Fprojects");

  const projects = await prisma.project.findMany({
    where: { userId: session.user.id },
    select: {
      id: true,
      title: true,
      status: true,
      layout: true,
      targetSeconds: true,
      genre: true,
      updatedAt: true,
      _count: { select: { scenes: true } },
    },
    orderBy: { updatedAt: "desc" },
  });

  return (
    <main className="page-container projects-page">
      <div className="projects-heading">
        <div className="page-heading">
          <p className="eyebrow">Your workspace</p>
          <h1>My projects</h1>
          <p>Pick up a video where you left off, or start a new story.</p>
        </div>
        <Link className="button button-primary" href="/projects/new">＋ Create video</Link>
      </div>

      {projects.length === 0 ? (
        <section className="projects-empty content-card">
          <span className="projects-empty-icon" aria-hidden="true">▶</span>
          <h2>Your first video starts with a story</h2>
          <p>Create a project and StoryReel will help turn your brief into scenes, narration and an editable video.</p>
          <Link className="button button-primary" href="/projects/new">Create your first video</Link>
        </section>
      ) : (
        <section className="projects-grid" aria-label="Existing projects">
          {projects.map((project) => {
            const openHref = projectHref(project.status, project.id, project._count.scenes);
            return (
              <article className="project-card" key={project.id}>
                <div className={`project-card-art project-art-${project.layout.toLowerCase()}`} aria-hidden="true">
                  <span>{project.layout === "PORTRAIT" ? "▯" : project.layout === "SQUARE" ? "□" : "▭"}</span>
                  <i>STORYREEL</i>
                </div>
                <div className="project-card-body">
                  <div className="project-card-title-row">
                    <div className="project-card-title-copy">
                      <span className={`project-status project-status-${project.status.toLowerCase()}`}>{statusLabel(project.status)}</span>
                      <h2>{project.title}</h2>
                    </div>
                    <span className="project-layout-badge">{project.layout.toLowerCase()}</span>
                  </div>
                  <p className="project-card-meta">{project.genre} <span>·</span> {project.targetSeconds}s <span>·</span> {project._count.scenes} scenes</p>
                  <p className="project-updated">Edited {project.updatedAt.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</p>
                  <div className="project-card-actions">
                    <Link className="button button-primary" href={openHref}>Open project <span aria-hidden="true">→</span></Link>
                    <details className="project-more-actions">
                      <summary aria-label={`More actions for ${project.title}`}>•••</summary>
                      <div>
                        <Link href={`/projects/${project.id}/story`}>Story</Link>
                        <Link href={`/projects/${project.id}/characters`}>Characters</Link>
                        <Link href={`/projects/${project.id}/scenes`}>Scenes</Link>
                        <Link href={`/projects/${project.id}/editor`}>Editor</Link>
                      </div>
                    </details>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </main>
  );
}
