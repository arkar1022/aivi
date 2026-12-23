import { StepNav } from "./StepNav";

/**
 * Shared chrome for every `/projects/:id/*` step page (story, characters,
 * scenes, editor). Each page still does its own session/ownership check
 * and data load, so this adds only the persistent `StepNav` -- previously
 * each page linked forward only (`<a href=".../scenes">Continue →`), with
 * no way back to an earlier step's data short of the browser Back button.
 */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id: projectId } = await params;
  return (
    <>
      <StepNav projectId={projectId} />
      {children}
    </>
  );
}
