# Task 1: Real fal + Replicate + HF Space adapters + credential-scheduler wiring
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m5-video.md · Spec: docs/spec/ARCHITECTURE.md §4.5 (VIDEO_CLIP), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics), §11 (API surface), §15 (M5 scope); docs/spec/AGENT_PROMPTS.md §8 (Wan 2.2 motion defaults, negative prompt, camera-phrase map). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M4 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/providers/fal/FalVideoProvider.ts`, `.../replicate/ReplicateVideoProvider.ts`, `.../hfSpace/HfSpaceVideoProvider.ts` (real `VideoProvider`s) and `apps/worker/src/providers/videoProviders.ts` (the dual-path dispatcher: mock under `MOCK_PROVIDERS=true`, else real `fal`/`replicate`/`hf_space` credentials via `credentialScheduler`, fal→Replicate→HF-Space priority per §8.3) — same shape as M3/M4's adapter tasks, this milestone's R4-flagged task (the third real credential-decrypt/external-API-call surface).
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/core/src/providers/gemini/GeminiImageProvider.ts` + `apps/worker/src/providers/imageProviders.ts` (the exact pattern to mirror: constructor-injectable client seam for tests, error classification per §8.2, decrypted-secret-never-leaves-closure discipline — same discipline `AzureTTSProvider.ts`/`ttsProviders.ts` already followed for M4), `packages/core/src/providers/types.ts`'s `VideoProvider` interface (`generate({image,prompt,negativePrompt,durationSec,steps?,seed?}, ctx)`, optional `checkContract?(ctx)`), the installed `@fal-ai/client`/`replicate`/`@gradio/client` packages' own READMEs/type definitions in `node_modules` for their exact API shape — this plan's own research confirmed all four new dependencies (the three SDKs plus `fluent-ffmpeg` for Task 2) exist and install cleanly via a real `npm install`, but did not verify every method signature
## Files allowed
- packages/core/package.json
- @fal-ai/client
- @gradio/client
- packages/core/src/providers/fal/FalVideoProvider.ts
- FalVideoProvider.test.ts
- packages/core/src/providers/replicate/ReplicateVideoProvider.ts
- ReplicateVideoProvider.test.ts
- packages/core/src/providers/hfSpace/HfSpaceVideoProvider.ts
- HfSpaceVideoProvider.test.ts
- apps/worker/src/providers/videoProviders.ts
- videoProviders.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-01.md (base checkout only)
## Change
- [ ] `package.json`: add `"@fal-ai/client": "^1.11.0"`, `"replicate": "^1.4.0"`, `"@gradio/client": "^2.9.0"` (all confirmed installable)
- [ ] `FalVideoProvider.ts`: constructor `{ apiKey: string }`; `generate()` calls fal's image-to-video endpoint (Wan 2.2 i2v model, per §1's tech-stack table) with `image`/`prompt`/`negativePrompt`/`durationSec`/`steps`/`seed`, polls or subscribes for the result per the SDK's own async job pattern, classifies SDK errors per §8.2; `apiKey` never logged or placed in a thrown error, same discipline as `GeminiImageProvider`/`AzureTTSProvider`
- [ ] `ReplicateVideoProvider.ts`: constructor `{ apiKey: string }`; `generate()` uses the `replicate` SDK's `run()`/predictions API against a Wan 2.2 i2v model version, same params, same error classification discipline
- [ ] `HfSpaceVideoProvider.ts`: constructor `{ hfToken: string; spaceId: string }` (per §8.4, `Client.connect(spaceId, { hf_token })`); `generate()` calls `client.predict("/generate_video", {...})` with §8.4's reference parameters (`input_image`, `prompt`, `steps: 4`, `negative_prompt`, `duration_seconds`, `guidance_scale: 1`, `guidance_scale_2: 1`, `seed`, `randomize_seed: true`), reading `[video, seed]` from the response; implements `checkContract(ctx)` calling `client.view_api()` and comparing against this exact expected parameter list, throwing `ProviderError("CONTRACT_CHANGED", ...)` on a mismatch (§8.4's own instruction, "on worker boot and every health check"); `maxConcurrency` guidance (§8.4: "one in-flight job per HF account") is the credential row's own `maxConcurrency` field (admin-configurable, M1), not hardcoded here
- [ ] `videoProviders.ts`: `getVideoProviders(prisma, deps?): Promise<VideoProvider[]>` — `MOCK_PROVIDERS=true` → `[MockVideoProvider]`; else queries enabled `fal`/`replicate`/`hf_space` credentials (each provider's own rows ordered by `priority asc` within that provider, per-provider-type grouping), wraps each in scheduler acquire/release, concatenates `[...fal, ...replicate, ...hfSpace]` so `runWithProviders`' fallback ladder tries fal first, then Replicate, then the HF Space pool, per §8.3's row for "Video clip"
## Test / evidence
unit tests against hand-built fake SDK clients (constructor-injected, zero network calls) for each of the three adapters, proving request shape and error classification, same style as `GeminiImageProvider.test.ts`/`AzureTTSProvider.test.ts`; `HfSpaceVideoProvider.test.ts` additionally proves `checkContract` throws `CONTRACT_CHANGED` on a parameter-list mismatch and passes silently on a match; `videoProviders.test.ts` — `MOCK_PROVIDERS=true` returns `[MockVideoProvider]` only; `MOCK_PROVIDERS=false` with one seeded credential per provider type returns all 3 wrapped providers in fal→replicate→hf_space order, scheduler acquire/release proven the same way `imageProviders.test.ts`/`ttsProviders.test.ts` already do — no real network call anywhere in this task's tests
## Command
`REDIS_URL=redis://127.0.0.1:6379 pnpm --filter @storyreel/core test`
## Proof
core suite green, no real network call made
`REDIS_URL=redis://127.0.0.1:6379 pnpm --filter @storyreel/core test`
## Done when
`MOCK_PROVIDERS=true` (the default) makes `getVideoProviders` return only the mock; no code path in this task ever makes a real network call during the test suite; all 6 named Commands from this plan's own lesson (core/worker/web test + lint/typecheck) are run and green before returning, not just the task's own named Command (M4's own repeated lesson).
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m5-video-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m5-video-t1
