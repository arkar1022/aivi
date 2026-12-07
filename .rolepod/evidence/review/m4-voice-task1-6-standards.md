# M4 Voice (Tasks 1-6) — Standards Review

## Scope
Diff `0d2ce8ce9690ccf9183bff88b18c0342bca0bf4e` (33 files) at tree `68e96f3`, read in full. All 33 changed files read; `sceneImage.ts` and `image/select/route.ts` read as comparison baselines (unchanged, for pattern parity).

Re-ran the three commands the brief asked for, on the current tree (not trusted from receipts):
- `pnpm --filter @storyreel/core lint` — clean
- `pnpm --filter @storyreel/worker lint` — clean
- `pnpm --filter @storyreel/web exec tsc --noEmit` — clean
Task 3's cross-package `myanmar-tools.d.ts` fix (triple-slash reference) holds; no regression reintroduced.

## Read
IDOR: retry/upload scope the `Scene` lookup to `{id, projectId}` (404 on mismatch); `select` checks `{id: assetId, sceneId, kind: "AUDIO"}` then scopes the final `scene.update` to `{id, projectId}` — identical shape to the existing, already-reviewed `image/select/route.ts` (verified byte-for-byte pattern match), not a new gap.
Credentials: `getTTSProviders` checks `MOCK_PROVIDERS` before any DB/decrypt/network call. `apiKey` lives only in `wrapCredential`'s local closure and `AzureTTSProvider`'s constructor-closure; no log/error/return path includes it (checked `classifyCancellation`, the catch-all, and the test asserting the secret never appears in a thrown error).
Connections: `getTtsQueue()` uses `connection ?? createConnection()`, not M3's default-parameter-expression bug. Test files close what they open (`ttsFitCheck.test.ts`'s `connection.disconnect()`; `ttsProviders.test.ts`'s scheduler `afterEach`/`redis.quit()` in `afterAll`).
inputHash/forceRegenerate: dedupe query is scoped `{sceneId, kind:"AUDIO", inputHash}`; `forceRegenerate` reaches the processor from both `scenes/run`'s `force` flag and `audio/retry`'s unconditional `true`.
Error handling: `ttsFitCheck.ts`'s catch block does set `Scene.audioStatus="FAILED"` with its own try/catch around the update and the SSE publish — Task 4's receipt claim holds on direct reading, matching `sceneImage.ts`'s contract exactly.

## Findings
- `apps/worker/src/processors/ttsFitCheck.ts:104` — BLOCKER — standards — `safeAppendJobEvent` is now duplicated verbatim across 5 processor files (`storyPlan.ts`, `characterImage.ts`, `sceneImage.ts`, `sceneScript.ts`, and this new one), each enforcing the identical "never let a JobEvent write failure mask the caller's error" rule, uncentralized — a future change to that contract requires editing 5 copies and a missed one silently diverges — move it into `apps/worker/src/lib/jobEvents.ts` (already imported by all 5) and delete the local copies.
- `apps/worker/src/providers/ttsProviders.test.ts:11,29` — MINOR — standards — top-level `const redis = new Redis(REDIS_URL)` is opened and later `quit()`-ed in `afterAll` but never used by any test body — dead resource, not a leak (it is closed) but unused — drop it.
- `apps/worker/src/processors/ttsFitCheck.ts:195` / `apps/worker/src/processors/sceneImage.ts:75` — MINOR — standards — `providerContext()` duplicated verbatim in both files (2 occurrences, below the 3+ threshold) — same note applies if a third copy appears.

## Risk surfaces touched
Credential decryption / external API call construction (Task 3, Azure) — covered above; no leak found. Flagged by the plan for a dedicated security-lens pass, which this report does not substitute for.

## Recommendation
REJECTED — the duplicate-`safeAppendJobEvent` finding crosses the skill's own 3+-files/uncentralized rule (now 5 files); everything else is clean or MINOR.
