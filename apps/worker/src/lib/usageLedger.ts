import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@storyreel/db";

export interface RecordUsageParams {
  projectId: string;
  credentialId?: string | null;
  provider: string;
  unitType: string;
  units: number;
  costUsd: number | null;
}

/**
 * Writes one `UsageLedger` row (ARCHITECTURE.md §5's data model, §13 "cost &
 * time estimate", §8.2 "Per-project budget cap" — none of this is write-through
 * anywhere in the codebase today). `UsageLedger.costUsd` is non-nullable in
 * `packages/db/prisma/schema.prisma`: a `null`/`undefined` `costUsd` (the
 * case under `MOCK_PROVIDERS=true`, where fixture providers report no real
 * cost) still persists a row, with `costUsd` recorded as `0` rather than the
 * row being skipped — so usage history (and `apps/worker/src/processors/
 * zip.ts`'s manifest "costs" section, which reads this table) stays
 * complete, and `apps/web/src/lib/budget.ts`'s spend aggregate never
 * silently undercounts a mocked run.
 */
export async function recordUsage(prisma: PrismaClient, params: RecordUsageParams): Promise<void> {
  await prisma.usageLedger.create({
    data: {
      id: randomUUID(),
      projectId: params.projectId,
      credentialId: params.credentialId ?? null,
      provider: params.provider,
      units: params.units,
      unitType: params.unitType,
      costUsd: params.costUsd ?? 0,
    },
  });
}

/**
 * Splits a provider id of the wrapped-credential shape
 * `"<provider>:<credentialRowId>"` (`apps/worker/src/providers/
 * imageProviders.ts` / `videoProviders.ts`'s own `wrapCredential`, e.g.
 * `"gemini:abc123"`) into its parts, for a `recordUsage` call made right
 * after a `runWithProviders` call in `characterImage.ts`/`sceneImage.ts`/
 * `videoClip.ts`. A fixture or non-credentialed id with no `:` (e.g. the
 * `MockImageProvider`/`MockVideoProvider` ids `"mock-image"`/`"mock-video"`,
 * or `videoClip.ts`'s own `"ken_burns"` Ken Burns fallback) has no
 * `ProviderCredential` row behind it — returns `credentialId: null` and the
 * whole id as `provider`.
 */
export function parseProviderId(id: string): { provider: string; credentialId: string | null } {
  const separatorIndex = id.indexOf(":");
  if (separatorIndex === -1) {
    return { provider: id, credentialId: null };
  }
  return { provider: id.slice(0, separatorIndex), credentialId: id.slice(separatorIndex + 1) };
}
