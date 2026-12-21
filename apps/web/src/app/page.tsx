import { redirect } from "next/navigation";
import { auth } from "../auth";

/** Send signed-in users to their projects dashboard. */
export default async function HomePage() {
  const session = await auth();
  if (session?.user?.id) redirect("/projects");
  redirect("/api/auth/signin?callbackUrl=%2Fprojects");
}
