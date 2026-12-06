# M1 Task 6 — Admin credentials (CRUD, encryption, env seeding, test-now) — Spec Review

## Scope
Diff: `.rolepod/evidence/review/m1-task6.diff`, H1 `b9a9c0a4893e2dc195ceb0eef2f79ec627feaa6d` (7 new files, 0 modified).
- `apps/web/src/app/admin/credentials/page.tsx` — read
- `apps/web/src/app/api/admin/credentials/route.ts` (GET list, POST create) — read
- `apps/web/src/app/api/admin/credentials/[id]/route.ts` (PATCH, DELETE) — read
- `apps/web/src/app/api/admin/credentials/[id]/test/route.ts` (POST test now) — read
- `apps/web/src/lib/credentialSeed.ts` — read
- `packages/core/src/crypto.ts` — read directly (not just diff summary)
- `packages/core/src/crypto.test.ts` — read
- `apps/web/src/app/api/admin/credentials/admin-credentials.test.ts` — read
- `packages/db/prisma/schema.prisma` — read (out-of-diff, checked `ProviderCredential.secretEnc: Bytes` and `CredStatus` enum match the code's assumptions)

## Read
Traced all 5 admin routes end to end for (a) response-leak paths and (b) role-check ordering.

- **GET list** (`route.ts:653-662`): `requireAdmin()` runs first; query uses `select: CREDENTIAL_SELECT`, which omits `secretEnc`. No spread of a wider Prisma result anywhere in this handler.
- **POST create** (`route.ts:664-700`): `requireAdmin()` first, then zod parse, then `encrypt()`, then `create({ data, select: CREDENTIAL_SELECT })`. `secretEnc` only ever set from `encrypt()`'s output — the zod schema (`createCredentialSchema`) has no `secretEnc` field, so a client cannot inject raw ciphertext. Response built only from the `select`-scoped `credential`.
- **PATCH** (`[id]/route.ts:138-170`): `requireAdmin()` first, before body parse. `secret` is destructured out of `parsed.data` into `data.secretEnc = encrypt(...)` only when present; the rest of `fields` is spread into `data` but `fields` cannot contain `secretEnc` since the zod schema never defines it. `update(... select: CREDENTIAL_SELECT)` — no raw/wider-select spread.
- **DELETE** (`[id]/route.ts:173-184`): `requireAdmin()` first; response is `{ ok: true }`, no credential payload at all — no leak surface.
- **POST test** (`[id]/test/route.ts:272-347`): `requireAdmin()` first, before any DB/secret work. `findUnique({ where: { id } })` (no `select`) does pull the full row including `secretEnc` into `credential` — this value is used only to build `ctx.credential.secret` via `decrypt()`, and is never returned. The final response is built from a *second* query, `update({ ..., select: { ...no secretEnc... } })`; the handler returns `NextResponse.json({ credential: updated })` using only that select-scoped object, not the earlier full-row `credential`. No path merges the two.
- Grepped all 5 handlers for `...credential` / `...row` spreads after an un-selected Prisma call feeding a response — none exist; every JSON response is built from a `select`-scoped result or a static literal (`{ok:true}`, error objects).

**Crypto (`packages/core/src/crypto.ts`)**: `encrypt()` calls `randomBytes(IV_LENGTH)` per invocation (true per-call random IV, confirmed by reading the source, not just the comment) and returns `iv(12) | authTag(16) | ciphertext`. `decrypt()` calls `decipher.setAuthTag(authTag)` before `decipher.update()`/`final()` — Node's GCM implementation verifies the tag on `final()` and throws on mismatch, so a tampered buffer is rejected rather than silently decrypted. `resolveKey()` enforces a 32-byte key. This matches §12's AES-256-GCM requirement. `crypto.test.ts` covers round-trip, IV randomness (`a.equals(b) === false`), ciphertext-tamper throw, IV-tamper throw, and bad-key-length throw — exercises the real behaviors, not stubs.

**Role gate**: all three route files define an identical `requireAdmin()` (401 no session, 403 non-admin) and every exported handler's first statement is `const admin = await requireAdmin(); if (admin.error) return admin.error;` — confirmed on GET, POST (both files), PATCH, DELETE, and test POST. No handler does a DB read, decrypt, or body parse before this check.

**§8.1 "write-only, never shown back"**: consistent across all 5 routes — `secretEnc` is never in any zod response-adjacent select, and plaintext `secret` is accepted only as input, never echoed.

## Risk surfaces touched
Credential encryption (crypto.ts) and admin authorization (all 5 routes) — both traced above, no leak or ordering defect found.

## Findings
None at BLOCKER/MAJOR/MINOR for the 5 routes' secret-exposure and role-check-ordering contract, or for the AES-256-GCM implementation.

- `apps/web/src/app/api/admin/credentials/[id]/test/route.ts:277` — MINOR — spec/standards — `findUnique` with no `select` pulls the full row (including `secretEnc`) into memory even though only `secret` and a handful of fields are used; not a leak (the full row is never returned) but a needless decrypted-row-in-memory window and a future-maintainer trap (the next person to touch this function could spread `credential` into a response without noticing `secretEnc` is present) — fix direction: use an explicit `select` that still includes `secretEnc` (needed for decrypt) plus only the other fields `ctx.credential` needs, so the shape no longer silently carries the secret past where it's needed.
- `apps/web/src/lib/credentialSeed.ts:769-793` — MINOR — spec — comment at `credentialSeed.ts:718-724` states there is no DB unique constraint on `(provider, label)` and the upsert is "safe at boot (single process, not run concurrently with itself)" — this is an acknowledged, documented limitation rather than a silent bug; flagging only because a future caller (e.g., a multi-instance boot or a manual re-seed script) could race two `findFirst`+`create` calls and duplicate a row. No fix required for this task's scope; worth a Follow-up if seeding is ever triggered from more than one process.

## Questions
None.

## Follow-ups
- `packages/db/prisma/schema.prisma` has no unique constraint on `ProviderCredential(provider, label)` — `credentialSeed.ts` depends on this for idempotency via `findFirst`, acknowledged in its own comment as out of this task's Files. A schema migration is a separate task's concern.

## Tests reviewed
`crypto.test.ts` genuinely exercises round-trip, IV randomness, both tamper cases (ciphertext and IV), and key-length validation — strong, asserts on real throw/value behavior, not mocked. `admin-credentials.test.ts` drives the real route handlers (not mocks of them) with only `auth()` mocked, asserts 401/403 for all 5 routes, asserts `secretEnc` is `undefined` in every JSON response while decrypting the DB row directly to confirm the real secret was stored, and the "test now" test forces a non-HEALTHY starting status before asserting the HEALTHY transition — meets all three acceptance tests (crypto round-trip, 403, test-now HEALTHY-transition).

## Recommendation
APPROVED — all 5 admin routes keep role-check first and keep `secretEnc` out of every response path by construction (zod schemas never define it, every response built from a `select` that omits it); crypto.ts uses a genuinely per-call random IV with GCM auth-tag verification on decrypt; one MINOR noted for future-proofing the test route's unselected `findUnique`.
