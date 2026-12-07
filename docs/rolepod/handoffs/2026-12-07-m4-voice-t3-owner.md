# Task 3: Real Azure + edge-tts adapters + credential-scheduler wiring
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m4-voice.md · Spec: docs/spec/ARCHITECTURE.md §4.6 (TTS + FIT_CHECK), §5 (data model), §6.1-6.3 (scene budget, text normalization, fit strategy), §8.1-8.3 (credential scheduler, error codes, fallback ladder), §11 (API surface), §15 (M4 scope); docs/spec/AGENT_PROMPTS.md §4 (VO Fitter prompt + schema). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M3 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/providers/azure/AzureTTSProvider.ts` and `packages/core/src/providers/edge/EdgeTTSProvider.ts` (real `TTSProvider`s) and `apps/worker/src/providers/ttsProviders.ts` (the dual-path dispatcher: mock under `MOCK_PROVIDERS=true`, else real `azure_tts`/`edge_tts` credentials via `credentialScheduler`, Azure-then-edge-tts fallback order per §8.3) — same shape as M3 Task 3's `GeminiImageProvider`/`imageProviders.ts`, this milestone's one R4-flagged task.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/core/src/providers/gemini/GeminiImageProvider.ts` + `apps/worker/src/providers/imageProviders.ts` (the exact pattern to mirror: constructor-injectable client seam for tests, error classification per §8.2, decrypted-secret-never-leaves-closure discipline), `packages/core/src/providers/types.ts`'s `TTSProvider` interface (`synthesize({text, voice, ratePercent, format}, ctx): Promise<{audio, durationSec, words}>`), the installed `microsoft-cognitiveservices-speech-sdk` and `msedge-tts` packages' own READMEs/type definitions in `node_modules` for their exact API shape (this plan's own research confirmed both packages exist and are installable, but did not verify every method signature — read the installed package, don't guess)
## Files allowed
- packages/core/package.json
- packages/core/src/providers/azure/AzureTTSProvider.ts
- AzureTTSProvider.test.ts
- packages/core/src/providers/edge/EdgeTTSProvider.ts
- EdgeTTSProvider.test.ts
- apps/worker/src/providers/ttsProviders.ts
- ttsProviders.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-03.md (base checkout only)
## Change
- [ ] `package.json`: add `"microsoft-cognitiveservices-speech-sdk": "^1.53.0"`, `"msedge-tts": "^2.1.1"` (both confirmed installable)
- [ ] `AzureTTSProvider.ts`: constructor `{ apiKey: string; region: string }` (Azure needs a region, not just a key — `env.AZURE_SPEECH_REGION` as a fallback default if not passed); `synthesize()` builds SSML embedding `req.ratePercent` (SSML `<prosody rate="...">`), calls the SDK's synthesis API, extracts word-boundary events into the `words` array, classifies SDK errors per §8.2 (401/403→`AUTH_INVALID`, 429→`RATE_LIMITED`, 5xx/timeout→`PROVIDER_UNAVAILABLE`); `apiKey` never logged or placed in a thrown error, same discipline as `GeminiImageProvider`
- [ ] `EdgeTTSProvider.ts`: constructor takes no credential (edge-tts is unofficial/free, ARCHITECTURE §1 — `id = "edge"`, no `apiKey`); `synthesize()` uses `msedge-tts`'s stream API, collects audio bytes, derives `words` from its metadata stream (word-boundary events) or a reasonable fallback (even-split estimate, if the package's boundary data turns out to need more plumbing than fits this task's scope — document whichever is actually built)
- [ ] `ttsProviders.ts`: `getTTSProviders(prisma, deps?): Promise<TTSProvider[]>` — `MOCK_PROVIDERS=true` → `[MockTTSProvider]`; else queries enabled `azure_tts` credentials (each needing `region` from `ProviderCredential.meta`, per ARCHITECTURE §8.1's `meta Json?` field) wrapped in scheduler acquire/release, THEN appends one `EdgeTTSProvider` unconditionally at the end of the list (edge-tts needs no credential row — it's the spec's own fallback-of-last-resort, §8.3's "Azure TTS → edge-tts"), so `runWithProviders`' own fallback ladder naturally tries Azure first and edge-tts second
## Test / evidence
`AzureTTSProvider.test.ts`/`EdgeTTSProvider.test.ts` — unit tests against a hand-built fake SDK client (constructor-injected, zero network calls), proving request shape and error classification, same style as `GeminiImageProvider.test.ts`; `ttsProviders.test.ts` — `MOCK_PROVIDERS=true` returns `[MockTTSProvider]` only; `MOCK_PROVIDERS=false` with a seeded `azure_tts` credential returns `[wrapped-azure, edge]` (2 providers, Azure first) and the wrapped Azure provider's `synthesize()` calls scheduler acquire/release (same scheduler-state-check pattern `imageProviders.test.ts` used) — no real network call anywhere in this task's tests
## Command
`REDIS_URL=redis://127.0.0.1:6379 pnpm --filter @storyreel/core test`
## Proof
core suite green, no real network call made
`REDIS_URL=redis://127.0.0.1:6379 pnpm --filter @storyreel/core test`
## Done when
`MOCK_PROVIDERS=true` (the default) makes `getTTSProviders` return only the mock; no code path in this task ever makes a real network call during the test suite.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m4-voice-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m4-voice-t3
