import { prisma } from "@storyreel/db";
import { auth } from "../../../auth";

/**
 * Admin credentials table (ARCHITECTURE.md §8.1 "Admin UI: table of
 * credentials per provider — label, status chip, in-flight, used today,
 * quota resets in, last error, priority, max concurrency; actions: add,
 * edit, test now, enable/disable, delete. Secrets are write-only (never
 * shown back)."). Server component: reads the list straight from Prisma
 * (never via a client-side fetch of the admin API) so a non-admin visitor
 * never receives credential data in the response at all — the 403 the API
 * route would return is moot here because this page never issues the
 * request for a non-admin session.
 */
export default async function AdminCredentialsPage() {
  const session = await auth();

  if (!session?.user?.id) {
    return <main><p>Sign in required.</p></main>;
  }
  if ((session.user as { role?: string }).role !== "ADMIN") {
    return <main><p>Forbidden: admin role required.</p></main>;
  }

  const credentials = await prisma.providerCredential.findMany({
    select: {
      id: true,
      provider: true,
      label: true,
      status: true,
      inFlight: true,
      usedToday: true,
      priority: true,
    },
    orderBy: [{ priority: "asc" }, { label: "asc" }],
  });

  return (
    <main>
      <h1>Provider credentials</h1>
      <table>
        <thead>
          <tr>
            <th>Label</th>
            <th>Status</th>
            <th>In-flight</th>
            <th>Used today</th>
            <th>Priority</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {credentials.map((c) => (
            <tr key={c.id}>
              <td>{c.label}</td>
              <td>{c.status}</td>
              <td>{c.inFlight}</td>
              <td>{c.usedToday}</td>
              <td>{c.priority}</td>
              <td>
                {/* add / edit / test now / enable-disable / delete call the
                    /api/admin/credentials* routes from client-side controls;
                    not built here — this task's Files allowed names only
                    this server component, not an interactive client form. */}
                <span data-credential-id={c.id}>—</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
