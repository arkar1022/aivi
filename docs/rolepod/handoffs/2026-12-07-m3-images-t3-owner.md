# Task 3: Real Gemini ImageProvider + credential-scheduler wiring
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m3-images.md · Spec: ARCHITECTURE.md §4.2 (CHARACTER_IMAGES), §4.4 (SCENE_IMAGE), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics — §8.4 not used until M5), §11 (API surface), §15 (M3 scope); AGENT_PROMPTS.md §7 (Gemini image prompt templates + example call). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation and M2 Story complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/providers/gemini/GeminiImageProvider.ts` (real `ImageProvider` using `@google/genai`, AGENT_PROMPTS §7.1/§7.2/§7.3's exact prompt templates and example-call shape) and `apps/worker/src/providers/imageProviders.ts` (the dual-path dispatcher: mock under `MOCK_PROVIDERS=true`, else real credentials + `credentialScheduler` acquire/release around each call) — this is the first real (non-mock) `LLMProvider`/`ImageProvider`/etc. adapter built in the whole project, and the first real use of M1's `credentialScheduler`/`runWithProviders` together.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none (independent of Tasks 1/2's own files, though Tasks 4/6 need all three)
## Read first
`packages/core/src/providers/types.ts` (`ImageProvider` interface this must implement exactly), `packages/core/src/providers/mock/mockImageProvider.ts` (the sibling mock, for file/export conventions), `packages/core/src/pipeline/credentialScheduler.ts` (`acquire(provider, jobType, candidates)`/`release(lease, outcome)` signatures), `packages/core/src/crypto.ts` (`decrypt(data, masterKey)`), AGENT_PROMPTS.md §7.1/§7.2/§7.3 (prompt text + example call, quoted in Change below)
## Files allowed
- packages/core/package.json
- @google/genai
- packages/core/src/providers/gemini/GeminiImageProvider.ts
- GeminiImageProvider.test.ts
- apps/worker/src/providers/imageProviders.ts
- imageProviders.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-03.md (base checkout only)
## Change
- [ ] `package.json`: add `"@google/genai": "^3.7.0"` (pin the version confirmed installable)
- [ ] `GeminiImageProvider.ts`: constructor takes `{ apiKey: string; model?: string }` (model default from `env.GEMINI_IMAGE_MODEL ?? "gemini-3.1-flash-image"`, per §1's tech-stack table); `generate(req, ctx)` builds the `contents` array per AGENT_PROMPTS §7.3's exact shape (`inlineData` parts for each `req.refs`, preceded by a `"Reference for {label}: keep this exact appearance."` text part when `refs.length > 0`, else the character-sheet template's bare form), calls `ai.models.generateContent({ model, contents, config: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: req.aspectRatio } } })`; on no `inlineData` part in the response, classify per §7.3's own comment: `finishReason === "SAFETY"` → `ProviderError("SAFETY_BLOCKED", ...)`, else `ProviderError("OUTPUT_INVALID", ...)`; on a thrown SDK error, map HTTP 429→`RATE_LIMITED`, 401/403→`AUTH_INVALID`, 5xx→`PROVIDER_UNAVAILABLE`, else rethrow as `PROVIDER_UNAVAILABLE` (§8.2's own classification table)
- [ ] `imageProviders.ts`: `getImageProviders(prisma, deps?): Promise<ImageProvider[]>` — `MOCK_PROVIDERS=true` (env, same flag M1/M2 already gate on) returns `[new MockImageProvider()]`; else queries `prisma.providerCredential.findMany({ where: { provider: "gemini", enabled: true } })` ordered by `priority asc`, returns one `GeminiImageProvider` per credential, each wrapped so a `generate()` call first `credentialScheduler.acquire("gemini", "SCENE_IMAGE"|"CHARACTER_IMAGE", candidates)`s a lease, decrypts that credential's `secretEnc`, runs the real call, then `release(lease, outcome)`s with the mapped `AcquireOutcome` (`SUCCESS` on success; `AUTH_INVALID` for that code; `QUOTA_EXHAUSTED` for that code; `FAILURE` for any other thrown `ProviderError`) — `WAITING_CREDENTIAL` (no candidate available) throws `ProviderError("PROVIDER_UNAVAILABLE", ...)` so `runWithProviders` (Task 4/6) can fall back/retry per its own ladder
## Test / evidence
`GeminiImageProvider.test.ts` — unit tests against a hand-built fake `@google/genai` client (constructor-injected, not a real network call) proving the request shape (parts order, `aspectRatio` passthrough) and each error classification (no `inlineData` + SAFETY finishReason → `SAFETY_BLOCKED`; no `inlineData` + other → `OUTPUT_INVALID`; thrown 429 → `RATE_LIMITED`); `imageProviders.test.ts` — `MOCK_PROVIDERS=true` returns exactly one `MockImageProvider`; `MOCK_PROVIDERS=false` with 2 seeded `gemini` credentials + a live Redis (credentialScheduler needs it) returns 2 providers whose `generate()` calls `acquire`/`release` (asserted via a scheduler-state check before/after, not a real Gemini call — no real network/API key in this test)
## Command
`REDIS_URL=redis://127.0.0.1:6379 pnpm --filter @storyreel/core test`
## Proof
core suite green, no real network call made in CI
`REDIS_URL=redis://127.0.0.1:6379 pnpm --filter @storyreel/core test`
## Done when
`MOCK_PROVIDERS=true` (the default, left untouched in `.env.example`) makes `getImageProviders` return only the mock; no code path in this task ever makes a real network call during the test suite or the Done-when check.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m3-images-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — this is the one condition that should actually stop the overnight autonomous run, since the Lead has no one to ask yet. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m3-images-t3
