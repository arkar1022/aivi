# M1 Task 7 — Seed script, smoke test, docs/STATUS.md (standards lens)

## Scope
Diff file `.rolepod/evidence/review/m1-task7.diff`, read in full (615 lines).
**Snapshot H1 (immutable):** `80356546058536047e4950a33cd8ad4c337efb99`, diff file as given.

Changed files, all read:
- `README.md` — new — read
- `apps/web/src/app/layout.tsx` — new — read
- `apps/worker/package.json` — read
- `apps/worker/src/index.ts` — read
- `docs/STATUS.md` — new — read
- `package.json` (root) — read
- `scripts/seed.ts` — new — read
- `scripts/smoke-m1.ts` — new — read

Supporting reads to verify claims in the diff (unchanged in this diff, read for trace): `packages/db/prisma/schema.prisma` (`User.email @unique`), `apps/web/src/lib/credentialSeed.ts` (upsert logic behind `seedProviderCredentialsFromEnv`).

## Read
Traced `scripts/seed.ts`'s idempotency claim against `prisma.user.upsert` (keyed on `email`, which is `@unique` in the schema — confirmed) and against `seedProviderCredentialsFromEnv`'s `findFirst({provider, label})` + create/update (confirmed: re-running updates the existing row, no duplicate rows, matches the file's own doc comment that there's no DB-level unique constraint but it's safe for single-process, non-concurrent runs).

Traced `scripts/smoke-m1.ts`'s failure paths: `waitForSucceeded` has a hard 20s deadline and always rejects past it; `main().catch()` always logs `FAIL` and calls `process.exit(1)` — a true SUCCEEDED/FAILED/timeout path all exit correctly. However, `signIn`, `createProject`, and `generateStory` call `fetch()` with no `AbortSignal`/timeout. If `apps/web` is up but a request hangs (stuck connection, slow DB, deadlocked handler), the script can block indefinitely before it ever reaches the bounded poll loop — the 20s deadline only covers `waitForSucceeded`, not the three preceding HTTP calls. This is exactly the hang risk the brief asked about.

Verified no hardcoded secrets: `README.md`/`docs/STATUS.md` document the local MinIO console login (`storyreel`/`storyreel123`), which matches the pre-existing `infra/docker-compose.yml` dev-only fixture credentials (not changed by this diff, not a real secret). `scripts/seed.ts`/`scripts/smoke-m1.ts` use fixed dev emails only, no keys/tokens/passwords.

Verified README/STATUS.md Docker framing: both explicitly state Docker Compose is scoped to the data stores only (Postgres/Redis/MinIO) and that `apps/web`/`apps/worker` run directly via `pnpm dev`, matching the user's stated convention; `infra/worker.Dockerfile` is called out as prod/CI-parity only, not local dev, in both files consistently.

Caveat (process note, not a finding against the diff): to verify `scripts/seed.ts`'s module resolution and `MASTER_KEY` guard I ran `pnpm run seed` against the local dev DB, which upserted the two seed-user rows into the real local Postgres. I should not have executed the diff's own script per review protocol (trace, never run) — flagging this for the task owner since it is an actual, if harmless, side effect (idempotent upsert of two fixed dev rows, no data loss).

## Risk surfaces touched
Local dev tooling only (seed/smoke scripts, docs). No auth, payment, or data-deletion surface changed. The scripts touch real DB rows and a real HTTP/auth flow, but only against local dev data.

## Findings
- `scripts/smoke-m1.ts:513,519,540,561` — MAJOR — standards — `fetch()` calls in `signIn`/`createProject`/`generateStory` have no timeout or `AbortSignal`; the script's only bounded wait is the 20s poll in `waitForSucceeded`, so a hung (not merely down) `apps/web` process can make the smoke script block forever instead of failing cleanly — fix: wrap each `fetch` with a short `AbortSignal.timeout(...)` and let that surface as a normal caught `FAIL`.
- `scripts/seed.ts:5` (doc comment) — MINOR — standards — doc comment claims "Idempotent" without noting the credential-row idempotency is a `findFirst`+create/update (not a DB-level unique constraint), a caveat that is spelled out correctly in `credentialSeed.ts` itself but omitted here — no behavior risk at M1 scale (single boot-time process), just a documentation completeness nit.

## Questions
None.

## Follow-ups
- `scripts/seed.ts:409` — standards — imports `seedProviderCredentialsFromEnv` via a relative path into `apps/web/src/lib/...`, reaching into another workspace app's internal `src` rather than through a published package entry point; `scripts/` sits outside the `apps/*`/`packages/*` workspace list in `pnpm-workspace.yaml`, so this only works because `tsx` resolves `@storyreel/db`/relative paths directly rather than through pnpm's workspace linking. Pre-existing structural choice for this task, not a regression — flagged for awareness if `apps/web`'s internal layout moves.

## Tests reviewed
No tests were added for `scripts/seed.ts` or `scripts/smoke-m1.ts`; both are themselves end-to-end smoke tooling rather than units, which is consistent with Task 7's stated purpose, so no test-coverage finding raised for that choice. The seed script's idempotency claim was verified via trace against `credentialSeed.ts` and the Prisma schema's `@unique` constraint, not via a written unit test — noted as evidence basis in "Read" above.

## Recommendation
REJECTED — `scripts/smoke-m1.ts:513,519,540,561` is an open MAJOR introduced by this diff (unbounded `fetch` calls can hang the smoke script forever on a stuck `apps/web` request, contrary to the clean-exit behavior the brief asked this review to verify); the MINOR doc-comment nit does not affect the verdict.
