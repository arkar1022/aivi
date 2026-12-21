import { prisma } from "@storyreel/db";
import { requireAdmin } from "../../../lib/requireAdmin";
import { CredentialsManager } from "./CredentialsManager";

export default async function AdminCredentialsPage() {
  const admin = await requireAdmin();
  if (admin.error) {
    if (admin.error.status === 401) return <main><p>Sign in required.</p></main>;
    return <main><p>Forbidden: admin role required.</p></main>;
  }

  const credentials = await prisma.providerCredential.findMany({
    select: {
      id: true,
      provider: true,
      label: true,
      enabled: true,
      status: true,
      inFlight: true,
      usedToday: true,
      priority: true,
      lastError: true,
      lastCheckedAt: true,
      meta: true,
    },
    orderBy: [{ priority: "asc" }, { label: "asc" }],
  });

  return (
    <main>
      <CredentialsManager
        initialCredentials={credentials.map((credential) => ({
          ...credential,
          lastCheckedAt: credential.lastCheckedAt?.toISOString() ?? null,
        }))}
        defaultSpaceId={process.env.HF_SPACE_ID?.trim() || "zerogpu-aoti/wan2-2-fp8da-aoti-faster"}
      />
    </main>
  );
}
