# Fix-core Round-2 Re-check

## Scope
Delta diff: `.rolepod/evidence/review/fix-core-delta.diff` — read in full (5 files: `credentialScheduler.ts`, `credentialScheduler.test.ts`, 2 new schema test files, `schema.prisma`).
Fix receipt: `docs/rolepod/tasks/2026-12-06-m1-foundation/fix-core.md` — read in full.
Original reports: `task1-spec.md`, `task3-spec.md`, `task3-standards.md` — read in full.
Supplemental check (not in the diff, read to verify no break): `packages/db/prisma/schema.prisma` model ordering (Character/Scene/Asset contiguity), `CredStatus` enum (`schema.prisma:99`, `credentialScheduler.ts:2` import) — confirmed `QUOTA_EXHAUSTED` is already a valid `CredStatus` literal, so the new `status: "QUOTA_EXHAUSTED"` return is type-safe, not a hack.
**H1→H2:** delta diff above is H2; H1 reports listed above are untouched.

## Findings — verdicts

1. **Undocumented staleness rule** (task1-spec MAJOR) — `packages/db/prisma/schema.prisma:161-167` — **ADDRESSED**. Doc comment quotes ARCHITECTURE.md §5 verbatim, states non-enforcement is explicit M1 scope. Verified `Character`/`Scene`/`Asset` are contiguous models (lines 168/182/205), so the single block does visibly cover all three as the receipt claims.

2. **Missing round-trip tests for User/ReferenceImage** (task1-spec MAJOR) — `packages/core/src/schemas/user.test.ts:1-22`, `packages/core/src/schemas/referenceImage.test.ts:1-25` — **ADDRESSED**. Each has one positive round-trip (asserts a field plus a default: `role`/`consentRealPerson`) and one negative test stripping a required field (`storageKey`/`email`), matching the existing 8-file pattern the original finding asked for.

3. **Non-atomic circuit-breaker update** (task3-standards MAJOR) — `packages/core/src/pipeline/credentialScheduler.ts:343-360` (`RELEASE_FAILURE_LUA`), called at `:542-549` — **ADDRESSED**. Traced the script: single `EVAL` (atomic by Redis's single-threaded execution — no other command can interleave inside one EVAL), does `INCR` failures → if `>= threshold`, `SET` failures to 0 and `INCR` backoffLevel, all in the one round trip, returning `{failures, level-or-0}`. Hand-simulated the new 9-concurrent-FAILURE test (`credentialScheduler.test.ts:219-239`, threshold=3): sequential atomic increments land failures at 1,2,3(trip→reset,level=1),1,2,3(trip→level=2),1,2,3(trip→level=3,reset), ending failures=0/level=3 — exactly what the test asserts. Genuinely fixes the double-increment/dropped-failure race the original finding described.

4. **No QUOTA_EXHAUSTED outcome** (task3-spec MAJOR) — `credentialScheduler.ts:257` (`AcquireOutcome`), `:502-533` (`release()` 3rd param + branch) — **ADDRESSED**. New outcome returns `status: "QUOTA_EXHAUSTED"`, `cooldownUntil: quotaResetAt`, does not touch `failuresKey`/`backoffLevelKey`. Confirmed `CredStatus` (Prisma enum, `schema.prisma:99`) already includes `QUOTA_EXHAUSTED` — no type widening needed, `tsc --noEmit` claim in the receipt is plausible. New test (`:195-217`) proves the failure counter is untouched across a QUOTA_EXHAUSTED release sandwiched between two FAILUREs. No existing caller of `release()` exists outside tests (confirmed by both original reports' grep), so the new optional 3rd parameter cannot break a caller.

5. **Flat TTL ignoring jobType** (task3-spec MAJOR) — `credentialScheduler.ts:284-300` (`JOB_TIMEOUT_MS_BY_TYPE`), `:447-448` (`acquire()` now reads `jobType`) — **ADDRESSED**. `jobType` param (previously `_jobType`, discarded) now drives `leaseTtlMs = jobTimeoutMs + margin`, with `this.opts.leaseTtlMs` override preserved for backward compat (the old TTL-crash-recovery test at `:110-124` still passes `{leaseTtlMs: 50}` unchanged and is not in the table-lookup path). New test (`:126-138`) proves VIDEO_CLIP (600s) outlives TTS (60s) by >60s. No off-by-issue found: unlisted jobType falls back to `DEFAULT_JOB_TIMEOUT_MS` (5 min), same as the old flat default, so a caller passing an unknown string degrades to prior behavior rather than breaking.

6. **No Redis connection error handling** (task3-standards MAJOR) — `credentialScheduler.ts:368-373` (`maxRetriesPerRequest: 3` in `fromUrl`), `:308-314` (`wrapRedisError`), applied in `acquire`/`release`/`liveInFlight` try/catch — **ADDRESSED**. Note: the constructor (`new CredentialScheduler(redis, opts)` used directly, e.g. by every test via `new Redis(REDIS_URL)`) does **not** get `maxRetriesPerRequest` — only `fromUrl` does. This is a narrower fix than "no Redis connection error handling" generically, but it's a known, reasonable scope line (constructor accepts a pre-built client, which is also how the test suite and any future DI-style caller would inject retry/timeout options themselves) and the `try/catch`+typed-error wrapping applies regardless of which path constructed the client. Not a regression; original finding's core gap (silent hang, raw ioredis error surfacing) is closed on the `fromUrl` path, the one production callers will use.

7. **Leaked test Redis connections** (task3-standards MAJOR) — `credentialScheduler.test.ts:16-24` (`createdSchedulers`/`newScheduler`), `:30-34` (`afterEach` closes all) — **ADDRESSED**. Every `it` now uses `newScheduler(...)` instead of a bare `new CredentialScheduler(new Redis(REDIS_URL))`; `afterEach` closes every tracked instance and clears the array. The stale `afterAll(() => scheduler?.close())` line closing only the last instance was removed. No instance escapes tracking (grepped the whole test file's hunks — every `scheduler = ` assignment in the diff goes through `newScheduler`).

## Pushback — HELD/REOPENED

- **Duplicated fault-injection scaffold across 4 mock providers** (task3-standards MAJOR) — out of scope for this delta (no mock-provider file touched); receipt states it is deliberately deferred per the brief, to be tracked as a plan follow-up, not silently dropped. Reasoning is sound and the brief explicitly scoped this round to the named findings 1–7 — **HELD**.

## New break inside the delta
None found. Checked specifically for: Lua syntax/logic error in `RELEASE_FAILURE_LUA` (none — traced above), QUOTA_EXHAUSTED breaking an existing caller (none exist to break; `CredStatus` already supports the value), per-jobType TTL off-by-issue (none — unlisted jobType safely falls back to the old default; explicit-override path unchanged).

## Follow-ups
- `credentialScheduler.ts`: `fromUrl` sets `maxRetriesPerRequest`, but the constructor path used directly (tests, and any future caller that builds its own `Redis` client) does not — worth a one-line doc note or a guard in the constructor itself if a non-`fromUrl` caller ever ships to production. Standards axis, not a blocker.
- task3-spec's Question on `runWithProviders.ts` unreachable-fallback branch — addressed by reasoning only (no code change, none required) in the receipt; not part of this delta's Files-allowed surface.

## Recommendation
APPROVED — all 7 BLOCKER/MAJOR fixes verified ADDRESSED at file:line with correct, traced logic (including a hand-simulation of the new atomic Lua script against its own concurrency test); the one pushback is HELD on sound reasoning; no new break introduced by the delta.
