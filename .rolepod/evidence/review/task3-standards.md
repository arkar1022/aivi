# M1 Task 3 — Provider Interfaces, Mock Providers, Credential Scheduler Review (standards lens)

## Scope
- `packages/core/package.json` — read
- `packages/core/src/pipeline/credentialScheduler.ts` — read
- `packages/core/src/pipeline/credentialScheduler.test.ts` — read
- `packages/core/src/pipeline/runWithProviders.ts` — read
- `packages/core/src/pipeline/runWithProviders.test.ts` — read
- `packages/core/src/providers/ProviderError.ts` — read
- `packages/core/src/providers/types.ts` — read
- `packages/core/src/providers/mock/mockImageProvider.ts` — read
- `packages/core/src/providers/mock/mockLLMProvider.ts` — read
- `packages/core/src/providers/mock/mockTTSProvider.ts` — read
- `packages/core/src/providers/mock/mockVideoProvider.ts` — read

**Snapshot H1 (immutable):** `b619cfd5ed498ca1567b3f1898b952835abe1277` — does not resolve in this repo (`git cat-file -t` fails; current HEAD is `b881509`). The diff's own file content is byte-identical to what is already checked out at HEAD (verified `credentialScheduler.ts` via `git show HEAD:... | diff`), so the diff is reviewable against the live tree despite the stale/invalid hash. Flagging the mismatch, not blocking on it.

## Read
Traced `acquire`/`release` end to end against `../schemas` `CredStatus` (`enums.ts`: HEALTHY, COOLDOWN, QUOTA_EXHAUSTED, INVALID, DISABLED) and the test suite's claimed orderings, capacity filtering, lease-TTL crash recovery, and circuit-breaker escalation. Grepped the whole diff for `console.`/`logger.`/`secret`/`token`/`password`: zero log calls exist anywhere in this diff — the `Logger` interface is declared in `types.ts` but never invoked, so no secret-adjacent logging path exists yet to leak credential material. `DecryptedCredential.secret` is never referenced outside its type declaration.

## Risk surfaces touched
Credential scheduler (Redis-backed lease + circuit breaker) — high-risk per brief.

## Findings
- `packages/core/src/pipeline/credentialScheduler.ts:378-387` — MAJOR — standards/correctness — `release()`'s failure-counter and backoff-level escalation is two separate non-atomic round trips (`INCR failuresKey` then, on threshold, `SET failuresKey 0` + `INCR backoffLevelKey`), unlike `acquire()`'s properly atomic `ACQUIRE_LUA` script — impact: for any credential with `maxConcurrency > 1`, two concurrent `FAILURE` releases racing past the threshold check can both execute the reset+escalate block, double-incrementing `backoffLevelKey` and skipping a backoff tier (e.g., jumping 1m→15m instead of 1m→5m), or one failure can be silently dropped by the interleaved reset — fix direction: fold the read-threshold-reset-escalate sequence into a Lua script (same EVAL pattern already used for `acquire`) so failure count, reset, and level increment are one atomic step.
- `packages/core/src/pipeline/credentialScheduler.test.ts:70,80,101,113,123,134,149,173,199` — MAJOR — standards (resource cleanup) — every `it` reassigns `scheduler = new CredentialScheduler(new Redis(REDIS_URL))`, but only the last-assigned instance is closed in `afterAll` (`await scheduler?.close()`); the other 8 `ioredis` connections created across the suite are never `.quit()`'d — impact: leaked open sockets/handles per test run (can cause open-handle warnings or hangs in CI depending on vitest's teardown), and masks the exact thing this diff needs to prove (clean connection lifecycle) — fix direction: collect each created client (or scheduler) in an array and close all of them in `afterEach`/`afterAll`, or share one `Redis` instance across tests.
- `packages/core/src/pipeline/credentialScheduler.ts:280-393` — MAJOR — standards (error handling) — no file in this diff has any try/catch, timeout, or explicit handling around a Redis call, and no `retryStrategy`/`maxRetriesPerRequest`/`enableOfflineQueue` option is set on `new Redis(...)` (confirmed by grep: no matches repo-wide) — impact: on a Redis connection failure, `ioredis`'s defaults (infinite reconnect retries, offline command queueing) mean `acquire`/`release` calls will hang rather than fail fast or log, silently stalling the credential-lease path with no operator signal — fix direction: set an explicit `maxRetriesPerRequest` (or wrap calls with a timeout) and have the caller surface/log a clear error when Redis is unreachable, rather than leaving it to ioredis's defaults.
- `packages/core/src/providers/mock/mockImageProvider.ts:1-39`, `mockLLMProvider.ts:1-52`, `mockTTSProvider.ts:1-52`, `mockVideoProvider.ts:1-44` — MAJOR — standards (duplicated code) — all four mock providers repeat the identical `delayMs`/`errorQueue`/`queueError()`/delay-then-shift-then-throw scaffold enforcing the same rule (one-shot fault injection for `MOCK_PROVIDERS=true`), not centralized — impact: a future change to the fault-injection contract (e.g., multi-shot queueing, typed retryAfterSec defaulting) must be hand-applied in 4 places — fix direction: extract a small shared base/mixin (e.g., `MockProviderFaultInjection`) that owns `delayMs`, `errorQueue`, and `queueError()`, leaving each provider to implement only its own `generate`/`synthesize`/`json`.
- `packages/core/src/pipeline/credentialScheduler.ts:290-300` — MINOR — standards — `leasesKey`/`failuresKey`/`backoffLevelKey` are never given a Redis TTL/expiry; for a credential that is disabled or deleted, its `failures`/`backoffLevel` keys persist in Redis forever — low risk at current scale (bounded by credential count) but worth an `EXPIRE` alongside the cooldown window for hygiene.

## Questions
- `packages/core/src/pipeline/credentialScheduler.ts:323-328` — the eligibility filter checks `enabled`, `status === HEALTHY | expired COOLDOWN`, and `dailyLimit`, but never excludes a candidate whose `status` is `QUOTA_EXHAUSTED` or `DISABLED` directly (only inferred via `enabled`/`usedToday`) — is a `ProviderCredential` row with `status: "QUOTA_EXHAUSTED"` and `usedToday < dailyLimit` (a reset race) expected to be admitted, or should `status` itself gate eligibility?

## Follow-ups
None.

## Tests reviewed
`credentialScheduler.test.ts` assertions are precise (exact `credentialId`, exact backoff-second windows) and exercise the TTL-crash-recovery and escalating-backoff paths directly against a real Redis instance (no mocked client), which is the right boundary for this component — but see the MAJOR connection-leak finding above; the suite's concurrency coverage is limited to sequential operations, so it does not actually exercise the `release()` race described in the first finding. `runWithProviders.test.ts` covers fallback, backoff-retry, immediate-fallback, repair-once, terminal-stop, and exhaustion paths with a fully mocked `call`/`sleep`, consistent with its spec table in `ARCHITECTURE.md §8.2`.

## Recommendation
REJECTED — two MAJOR findings on the high-risk credential scheduler (non-atomic circuit-breaker update, leaked test Redis connections) plus a MAJOR missing-error-handling gap on Redis connectivity and a MAJOR duplicated fault-injection scaffold across the four mock providers.
