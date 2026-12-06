# M1 Task 6 — Admin Credentials (standards lens) Review

## Scope
Diff file `/Users/arkar/Documents/StoryReel/.rolepod/evidence/review/m1-task6.diff`, all 7 files read in full:
- `apps/web/src/app/admin/credentials/page.tsx` — read
- `apps/web/src/app/api/admin/credentials/route.ts` — read
- `apps/web/src/app/api/admin/credentials/[id]/route.ts` — read
- `apps/web/src/app/api/admin/credentials/[id]/test/route.ts` — read
- `apps/web/src/app/api/admin/credentials/admin-credentials.test.ts` — read
- `apps/web/src/lib/credentialSeed.ts` — read
- `packages/core/src/crypto.ts` + `crypto.test.ts` — read

**Snapshot H1 (immutable):** `b9a9c0a4893e2dc195ceb0eef2f79ec627feaa6d`

## Read
Grepped all five changed/created credential files plus `crypto.ts` for `console.*` and `MASTER_KEY` to confirm no logging path and no error message embeds the key material (only `key.length`, never the key bytes/string). Traced `requireAdmin()` across the 3 route files + the inline equivalent in `page.tsx` (4 occurrences total) — identical body (401 unauthenticated / 403 non-ADMIN) in each, no drift, all 5 handlers (`GET`, `POST` create, `PATCH`, `DELETE`, `POST test`) call it first before touching Prisma or `decrypt()`. Traced `decrypt()`'s only call site outside tests, `[id]/test/route.ts:287`, against `crypto.ts`'s GCM auth-tag check (`decipher.setAuthTag`), confirmed by `crypto.test.ts`'s tamper tests — throws `Error`, never crashes the process, but the call is **not** wrapped in the route's own `try`, which only covers `ping()` (lines 314-322). Read `credentialSeed.ts`'s `findFirst` + `create`/`update` upsert and its own doc comment already flagging the race.

## Risk surfaces touched
Credential encryption (AES-256-GCM in `packages/core/src/crypto.ts`), admin authorization (`requireAdmin()` × 4 call sites).

## Findings
- `apps/web/src/app/api/admin/credentials/route.ts:110-119` (identical at `[id]/route.ts:110-119`, `[id]/test/route.ts:207-216`, and inlined again at `admin/credentials/page.tsx:24-29`) — MAJOR — standards (duplicated code) — `requireAdmin()` is copy-pasted verbatim into 3 separate route files plus re-inlined a fourth time in the page component, all enforcing the same admin-role rule; a future change to the rule (e.g., adding an `impersonation` check, or a new role tier) only needs to touch one of the four to silently create a route that is 401/403-gated differently from its siblings — impact is exactly the "missed route" risk the brief asks about, currently avoided only because all four copies still happen to match. Fix: extract one `requireAdmin()` (or a `withAdminAuth` wrapper) into a shared module (e.g. `apps/web/src/lib/adminAuth.ts`) and import it in all four places.
- `apps/web/src/app/api/admin/credentials/[id]/test/route.ts:287` — MINOR — standards — `decrypt(credential.secretEnc, masterKey)` sits outside the `try` block that wraps `ping()` (lines 314-322), so a corrupted/tampered `secretEnc` row throws an uncaught `Error` that bubbles out of the route handler instead of being recorded as a `status`/`lastError` the same way a provider-ping failure is. Framework-level catch still turns this into a 500 (no crash — confirmed no `process.exit`/`process.on` path exists here), so this is not a BLOCKER, but it's an inconsistency in the "test now" contract: decrypt failures and ping failures are different failure modes with the same expected shape. Fix: move the `decrypt()` call inside the same try/catch and map a decrypt failure to a `status` (e.g. `"INVALID"`) with a safe message, never the raw error (which could otherwise include partial plaintext in exotic Node error formatting).
- `apps/web/src/lib/credentialSeed.ts:769-793` — MINOR — standards — `findFirst` + `create`/`update` upsert has a TOCTOU race if `seedProviderCredentialsFromEnv` runs twice concurrently (two processes could both see "not found" and both `create`, hitting no DB unique constraint on `(provider, label)` per the file's own doc comment at lines 719-724). Acceptable as documented: single-process, boot-time, not expected to run concurrently with itself. No fix required; flagged as pre-existing/accepted risk per brief.

## Questions
None.

## Follow-ups
None.

## Tests reviewed
`crypto.test.ts` covers round-trip, random-IV-per-call, tamper-on-ciphertext, tamper-on-IV, and bad-key-length — all via real `encrypt`/`decrypt`, no mocking of crypto primitives; assertions are concrete (`toThrow()`, byte-level tamper). `admin-credentials.test.ts` drives all 5 routes through `requireAdmin()` for both no-session (401) and non-admin (403), covers create/list/update/delete round-trip against the real `secretEnc` column (verifying it is never serialized to the client and does decrypt server-side to the posted plaintext), and env-seeding idempotency (second run `created: false` for all). Mock boundary is `auth()` only; Prisma runs against a real test DB — reasonable boundary for this surface. No test currently exercises a tampered/corrupt `secretEnc` row through the `/test` route (would have caught the finding above).

## Recommendation
REJECTED — open MAJOR: `requireAdmin()` duplicated verbatim across 4 sites (`route.ts:110-119`, `[id]/route.ts:110-119`, `[id]/test/route.ts:207-216`, `page.tsx:24-29`), introduced in this diff, not pre-existing. The two MINORs do not block.
