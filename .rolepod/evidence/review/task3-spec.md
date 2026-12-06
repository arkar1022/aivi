# M1 Task 3 — Provider interfaces / mock providers / credential scheduler — Spec Review

## Scope
- Read in full: `packages/core/src/pipeline/credentialScheduler.ts`, `credentialScheduler.test.ts`, `runWithProviders.ts`, `runWithProviders.test.ts`, `providers/ProviderError.ts`, `providers/types.ts`, `providers/mock/mock{Image,Video,TTS,LLM}Provider.ts`, `package.json` (ioredis dep).
- Also read: `SKILL.md` "Provider interfaces" block (verbatim quote) and `packages/core/src/schemas/enums.ts` (`CredStatus`, `JobStatus`).
- Confirmed via `grep`: no file outside the scheduler/test files references `CredentialScheduler` or `runWithProviders` — this diff is unintegrated into any pipeline caller (apps/worker not touched).
**Snapshot H1 (immutable):** `b619cfd5ed498ca1567b3f1898b952835abe1277`.

## Read
- Interface transcription (`ProviderError.ts`, `providers/types.ts`): compared line-by-line against SKILL.md's block — the four provider interfaces, `ProviderContext`, and the `ProviderError` code union (order and all 10 codes) are faithful, verbatim transcriptions.
- `acquire()`: traced filter (enabled, HEALTHY|expired-COOLDOWN, dailyLimit) → order (priority, inFlight, usedToday) → per-candidate atomic Lua acquire (ZREMRANGEBYSCORE + ZCARD + ZADD). The Lua step is correctly atomic, so two concurrent `acquire()` calls racing on the same credential cannot both succeed past `maxConcurrency` — confirmed no double-acquire there.
- `release()`: traced FAILURE path (incr counter → at 3, reset counter, incr backoff level, compute cooldown) against the breaker tests (3 fails → COOLDOWN ~60s; 6 fails total → ~300s); traced AUTH_INVALID → INVALID; SUCCESS/CANCELLED → full reset.
- `runWithProviders`: traced RATE_LIMITED/PROVIDER_UNAVAILABLE (backoff then fallback), AUTH_INVALID/QUOTA_EXHAUSTED/CONTRACT_CHANGED (immediate fallback), OUTPUT_INVALID (one repair, same provider), terminal codes (no retry/fallback), exhaustion (rethrow last error).

## Risk surfaces touched
Credential scheduler (Redis lease/circuit-breaker state) — HIGH-RISK SURFACE per brief.

## Findings

- `packages/core/src/pipeline/credentialScheduler.ts:314-321` — MAJOR — spec — §8.1 pseudocode: "lease with TTL (**job timeout + margin**)" — a per-job value. The implementation's `leaseTtlMs` is a single constructor-time default (5 min flat) and `acquire()`'s `jobType` parameter is received and immediately discarded (`_jobType: string`, never read). — Impact: any job whose real timeout exceeds 5 minutes (e.g., a Wan 2.2 video job, which the SKILL.md intro says takes real generation time) has its lease silently expire and get re-acquired by another worker while the original job is still running — a genuine double-acquire of the same credential slot, exactly the failure mode the brief asked me to check for. — Fix direction: thread a per-call `jobTimeoutMs` (keyed by `jobType`, mirroring `runWithProviders`'s `DEFAULT_MAX_ATTEMPTS`/`DEFAULT_BASE_BACKOFF_SEC` tables) into `acquire()` and compute TTL = timeout + margin there, instead of one global default.

- `packages/core/src/pipeline/credentialScheduler.ts:242,363-389` — MAJOR — spec — `AcquireOutcome` is `"SUCCESS" | "AUTH_INVALID" | "FAILURE" | "CANCELLED"` — it has no `QUOTA_EXHAUSTED` case, and `CredStatus` includes `QUOTA_EXHAUSTED` (`packages/core/src/schemas/enums.ts:83`) which `release()` can never produce. — Impact: a provider call that throws `ProviderError("QUOTA_EXHAUSTED", …)` has no outcome value to report that distinctly; if the caller maps it to `"FAILURE"` (the only fallback), quota exhaustion — an expected, deterministic condition — trips the same consecutive-failure circuit breaker as a flaky/down provider, putting a perfectly healthy but quota-capped credential into exponential-backoff `COOLDOWN` instead of a quota-aware `QUOTA_EXHAUSTED` state keyed off `quotaResetAt` (which the candidate struct carries but `release()` never writes back). — Fix direction: add a `QUOTA_EXHAUSTED` outcome that sets status `QUOTA_EXHAUSTED` without touching the failure counter/backoff level.

- `packages/core/src/pipeline/credentialScheduler.ts` / `runWithProviders.ts` — MINOR (scope note, not a defect in the code shown) — spec/arch — §8.1's `if none: job → WAITING_CREDENTIAL, retry after min(cooldownUntil, quotaResetAt, 60s)` is not implemented anywhere in this diff (confirmed no caller exists yet — grep found zero references to either module outside their own files/tests), and `runWithProviders` never calls `CredentialScheduler.acquire/release` at all. This means the brief's "fail to release on an exception path" risk cannot yet be exercised by any real code path — there is no integration point to leak a lease at. Flagging so the integration PR is held to a `try/finally release()` pattern; not a blocker on this diff since the task's stated surface (interfaces, mocks, scheduler unit) doesn't yet claim to wire these together.

## Questions
- `packages/core/src/pipeline/runWithProviders.ts:619-621` — Unknown-but-`ProviderError` codes fall through to "treat as fallback-eligible". Given the code union is a closed, exhaustive type, is this reachable at all, or is it a speculative defensive branch? If unreachable, it's untested speculative generality; if reachable (e.g., a provider adapter bug produces a code outside the union at runtime, defeating the type system), it deserves its own test.

## Tests reviewed
`credentialScheduler.test.ts` (9 tests) runs against live Redis per the brief's acceptance criteria and does correctly prove ordering, filtering, TTL-based lease recovery, and the 3-failure → COOLDOWN transition with exponential escalation (1m → 5m) — strong, concrete assertions, not loosened. `runWithProviders.test.ts` (6 tests) uses an injectable `sleep`/`jitter` and a mock `call`, correctly isolating backoff math from wall-clock time. Neither suite exercises the two MAJOR gaps above (job-type-specific TTL, QUOTA_EXHAUSTED outcome) because the code doesn't expose a lever for either — the tests are consistent with the code as written, not with §8.1 as written.

## Recommendation
REJECTED — two MAJOR spec deviations on the high-risk credential-scheduler surface (per-job lease TTL replaced by a global 5-minute default despite the `jobType` parameter being read and discarded; no `QUOTA_EXHAUSTED` outcome/state path), either of which the brief named as a correctness risk to check.
