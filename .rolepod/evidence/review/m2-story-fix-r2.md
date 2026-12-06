# M2 Story — Fix-Verify Round 2 Re-check

## Scope
Delta diff read in full: `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/sceneScript.test.ts`, `packages/core/src/schemas/character.ts`, `packages/core/src/schemas/character.test.ts` — all 4 files `read`.
Also read directly for verification (not just trusted from the fix brief): `ARCHITECTURE.md` §4.3, `apps/worker/src/lib/redisPubSub.ts` (`RedisPublisher` definition), `apps/worker/src/processors/storyPlan.test.ts` (the cited "subscriber cleanup pattern"), the full post-fix `character.ts`.

**Snapshot H1 (immutable):** tree `0fbd2e94f188f3e5d2b7f63175871becc7e3c80e` / `dde3ae5`, diff hash `6bcb694ec867d3684354c4fec247b31aeecf6cfc` (per original reports).
**H2 (this re-check):** range `dde3ae5..5ee0de4`, diff hash `55d867895126e3558114e5912bd6a819667d1927`, scoped to the 4 files above.

## Read
Traced each of the 3 named findings against the actual H2 diff, not the fix brief's prose claims.

## Findings (verdicts on the 3 named fixes)

- **spec MAJOR — ARCHITECTURE.md §4.3 aggregate duration budget** — `apps/worker/src/processors/sceneScript.ts:146,154,168-177` — **ADDRESSED**. §4.3 reads "durations sum ≈ target (±5%)" (`ARCHITECTURE.md:127`). The diff adds `totalDurationSec` (declared once outside the chunk loop, line 146) accumulated per scene across every chunk (line 154), then compared against `targetSeconds × 0.95` / `× 1.05` (lines 168-170) after the loop and before `Project.status = SCENES_READY`, emitting a `DURATION_BUDGET_EXCEEDED` warning `JobEvent` via the existing `safeAppendJobEvent` — same flag-not-reject shape as the pre-existing `VO_BUDGET_EXCEEDED` check. Verified the new tests' arithmetic by hand: `targetSeconds=47` → `sceneCount=ceil(47/5)=10` → mock fixture emits `duration_sec=5`/scene → total `50s`; bounds `[44.65, 49.35]`; `50 > 49.35` → correctly flagged (`sceneScript.test.ts:117-123`). `targetSeconds=50` → total `50s`, bounds `[47.5, 52.5]` → correctly not flagged (`sceneScript.test.ts:127-135`). The pre-existing 85s-target test (unchanged by this diff) stays in-range and its assertion `["RUNNING","SUCCEEDED"]` is untouched, consistent with no regression there.

- **standards MINOR — character.ts nullability mismatch** — `packages/core/src/schemas/character.ts:8,11` — **ADDRESSED**. `nameEn`/`personality` widened from `z.string()` to `z.string().nullable()`, matching the Prisma `String?` columns the original finding cited. New test (`character.test.ts:191-195`) parses `{ ...validCharacter, nameEn: null, personality: null }` and asserts both resolve to `null`. Confirmed the existing "rejects a character missing nameEn" test still holds: `.nullable()` (without `.optional()`) still requires the key present, only permits a `null` value, so an omitted key still throws — the two tests do not contradict each other.

- **standards MINOR — leaked Redis duplicate connection in sceneScript.test.ts** — `apps/worker/src/processors/sceneScript.test.ts:9-11,18-19` and the new `runProject` helper (lines 84-85, 102-103) — **ADDRESSED**, with one inaccuracy in the fix brief worth flagging. The duplicate connection is now captured (`publisherConnection`) and closed in every `finally` block, including the two new tests' shared `runProject` helper, so the leak itself is closed. However, the brief claims this "match[es] the subscriber cleanup pattern already used in storyPlan.test.ts" — checked `storyPlan.test.ts:151-152` directly: that pattern calls `await subscriber.unsubscribe(); await subscriber.quit();` (a graceful, awaited close), whereas the fix uses an unawaited `publisherConnection.disconnect()` (an immediate, non-graceful close). This is not a functional problem here — the publisher is a fire-and-forget pub-only connection with no pending commands to flush by the time `worker.close()` has resolved — so the leak finding itself is still closed, but the brief's "matching" claim is not literally accurate. Not severity-worthy on its own; noting it only since the brief's claim should not be taken as verified.

## Regression check (new code introduced by this delta)
No new break found. The new `describe` block uses its own `randomUUID()`-suffixed queue name, project, job, and connection, isolated from the pre-existing `describe` block (per its own comment, verified true in the diff) — no shared-state race introduced. The new block's own `afterAll` closes `worker`, `queueEvents`, obliterates/closes `queue`, and disconnects `connection` — no new leak from the added test infrastructure itself.

## Questions
None.

## Follow-ups
None beyond what the original reports and the Lead's own accepted-Follow-up call (the spec MINOR on approve-route placement) already track — unchanged by this delta, out of scope here.

## Tests reviewed
Both new `sceneScript.test.ts` cases assert exact `JobEvent` sequences and exact `data` payloads (not just "warning exists"), and the math behind each fixture (`targetSeconds` → `sceneCount` → fixture total) is documented in-line and verified above by hand. The `character.test.ts` addition asserts the parsed value, not just "does not throw." No regression-by-loosening found in either changed test file.

## Recommendation
APPROVED-WITH-NITS — all 3 named findings (1 MAJOR, 2 MINOR) ADDRESSED at H2; no new BLOCKER/MAJOR introduced in the delta; one non-blocking nit (the fix brief's "matching the subscriber pattern" claim overstates the match — `disconnect()` vs `quit()` — functionally harmless here).
