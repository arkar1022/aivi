# M4 Voice — Fix-verify Round 2 Re-check

## Scope
Delta diff: `.rolepod/evidence/review/m4-voice-fix-r2.diff` (hash: cbfeffa678dc60f3832b0eab1c02cd1c4d98fe3c).
H1 (before fix): `68e96f3`. H2 (after fix): `81af12b`.

Files in diff, all read:
- `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx` — read (hunk + lines 511, 606, 624 for `audioTakes` scope)
- `apps/worker/src/lib/jobEvents.ts` — read in full
- `apps/worker/src/processors/{characterImage,sceneImage,sceneScript,storyPlan,ttsFitCheck}.ts` — read (hunks + grep for remaining `safeAppendJobEvent`/`appendJobEvent`/`PrismaClient` usage)
- `apps/worker/src/providers/ttsProviders.test.ts` — read (hunk + grep for remaining `Redis`/`REDIS_URL` usage)
- `packages/core/src/providers/azure/AzureTTSProvider.ts` (+ `.test.ts`) — read in full (`escapeSsml`, `localeFromVoice`, `buildAzureSsml`, new test)

One hop out, read to confirm end-to-end plumbing: `apps/web/src/app/api/projects/[id]/scenes/run/route.ts` (force → idempotencyKey → forceRegenerate plumbing, pre-existing Task 4 code, unchanged in this delta).

## Read
Traced all three findings from entry to exit; see per-finding verdicts below. Also diffed `68e96f3..81af12b --stat` to confirm no file outside the five named findings' scope was touched by code changes (docs/plan/handoff files also changed in that commit are out of review scope — process artifacts, not product code).

## Risk surfaces touched
- Idempotency/dedupe key generation (TTS job force-regenerate path) — read-only confirmation, not modified by this delta.
- SSML construction from user-controlled `Project.voiceId` — security-relevant, fixed in this delta.
- Shared worker helper (`safeAppendJobEvent`) call sites across 5 job processors — refactor only, no behavior change confirmed.

## Findings — BLOCKER/MAJOR fix verdicts

1. **Spec MAJOR — "Regenerate audio" force flag** — `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx:402` — **ADDRESSED**.
   `body: JSON.stringify({ stages: ["audio"], ids: [scene.id], force: audioTakes.length > 0 })`. `audioTakes` already in scope (`:511`, `assets.filter((a) => a.kind === "AUDIO")`), same value used by the render block (`:606`, `:624`).
   Traced to `apps/web/src/app/api/projects/[id]/scenes/run/route.ts:109-132`: `force` true → idempotency key gets a `randomUUID()` suffix (`TTS:${scene.id}:${randomUUID()}`), `existing = force ? null : await prisma.job.findUnique(...)` skips dedupe, `forceRegenerate: force || undefined` is threaded into `ttsQueue.add`. This is pre-existing Task 4 plumbing, unmodified by this delta — the UI now drives it correctly.

2. **Standards BLOCKER — `safeAppendJobEvent` duplication (5 files)** — `apps/worker/src/lib/jobEvents.ts:31-38` — **ADDRESSED**.
   Exactly one definition remains, exported from `jobEvents.ts`, identical try/catch/`console.error` body to the five deleted local copies. Grep confirms all 5 processors (`storyPlan.ts`, `characterImage.ts`, `sceneImage.ts`, `sceneScript.ts`, `ttsFitCheck.ts`) now `import { safeAppendJobEvent } from "../lib/jobEvents"` and have zero remaining local `async function safeAppendJobEvent` definitions. All call sites (`prisma, { jobId, level, message, data? }`) unchanged — no behavior change.

3. **Security MAJOR — SSML injection via unescaped `voice`/`locale`** — `packages/core/src/providers/azure/AzureTTSProvider.ts:64-67` — **ADDRESSED**.
   Both `escapeSsml(locale)` (`xml:lang` attribute) and `escapeSsml(voice)` (`voice name` attribute) are now applied; `escapeSsml` itself (unchanged, lines 48-55) escapes `&`, `<`, `>`, `"`, `'`. The fix round's claim that it also closed the `locale`/`xml:lang` vector (beyond the `voice name` attribute the original finding named) is verified true — `localeFromVoice` derives `locale` from the same unconstrained `voice` string and falls back to the full raw string when it contains no hyphen, so a hyphen-free malicious `voiceId` would otherwise still inject via `xml:lang`.
   New test (`AzureTTSProvider.test.ts:65-78`) is a real escaping assertion, not a no-throw smoke test: it asserts the raw crafted payload and its embedded tags (`<prosody rate="+200%">`, `<audio src=`) never appear verbatim, and that the fully-escaped form (`x&quot;&gt;&lt;prosody rate=&quot;+200%&quot;&gt;&lt;audio src=&quot;...&quot;/&gt;&lt;/prosody&gt;&lt;voice name=&apos;y`) does appear.

## New-break check (regression inside the delta)
`apps/worker/src/providers/ttsProviders.test.ts` — top-level `const redis = new Redis(REDIS_URL)` and its `afterAll(quit())` removed. Confirmed genuinely dead: both remaining tests construct their own inline `new Redis(REDIS_URL)` (lines 71, 121), owned and closed by `CredentialScheduler`/the `schedulers` array's cleanup. `Redis` import still used. No regression.

No other new or broken behavior found in the ~297-line delta.

## Questions
None.

## Follow-ups
None — the dismissed standards MINOR (`providerContext()` duplicated in 2 files, below the 3+ threshold) was never a BLOCKER/MAJOR and is outside this re-check's scope per the brief (MINORs never need a re-check round).

## Tests reviewed
- `AzureTTSProvider.test.ts` new case: strong — asserts both negative (raw/partial payload absent) and positive (escaped form present) conditions against a realistic attack string, not just non-throwing execution.
- `ttsProviders.test.ts`: the removed `redis`/`afterAll` pair had no live assertions depending on it; the two tests that do need Redis own their connections independently. No assertion coverage lost.
- Worker processor tests: unchanged test counts/bodies per the diff — consistent with "no behavior change" for the `safeAppendJobEvent` refactor.

## Recommendation
APPROVED — all 3 BLOCKER/MAJOR findings ADDRESSED at H2, no new break introduced in the delta.
