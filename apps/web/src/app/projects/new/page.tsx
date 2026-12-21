import { redirect } from "next/navigation";
import { auth } from "../../../auth";
import { NewProjectForm } from "./NewProjectForm";

/**
 * `/projects/new` setup wizard entry (ARCHITECTURE.md §4.1, §11 "create
 * (setup)"). Server component auth gate, matching `admin/credentials/
 * page.tsx`'s pattern of checking the session up front before rendering —
 * here a signed-out visitor is sent to Auth.js's built-in sign-in page
 * (no custom `/sign-in` route exists in this repo) rather than shown an
 * inline message, since this page has no "read-only" content to gate.
 */
export default async function NewProjectPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  return (
    <main className="page-container">
      <div className="page-heading">
        <p className="eyebrow">Your next story starts here</p>
        <h1>Create a video from your idea</h1>
        <p>Tell StoryReel what you have in mind. We’ll shape it into scenes, illustrations, and Burmese narration.</p>
      </div>
      <NewProjectForm />
    </main>
  );
}
