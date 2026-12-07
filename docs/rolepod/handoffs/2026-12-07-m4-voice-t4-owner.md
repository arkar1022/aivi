# Task 4: TTS+FIT_CHECK processor + scenes/run "audio" stage
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m4-voice.md · Spec: docs/spec/ARCHITECTURE.md §4.6 (TTS + FIT_CHECK), §5 (data model), §6.1-6.3 (scene budget, text normalization, fit strategy), §8.1-8.3 (credential scheduler, error codes, fallback ladder), §11 (API surface), §15 (M4 scope); docs/spec/AGENT_PROMPTS.md §4 (VO Fitter prompt + schema). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M3 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`scenes/run`'s `stages` array accepts `"audio"`; the processor (`ttsFitCheck.ts`) normalizes the scene's voiceover (Task 1), synthesizes via `runWithProviders` + `getTTSProviders` (Task 3), measures duration against `scene.durationSec - VO_PADDING(0.3s)`, and runs the Task 2 fit-strategy loop in-process (re-synthesizing on a rate-up action, calling the VO-Fitter LLM on a shorten action, flagging — not implementing — scene-extend since that needs EDL/timeline changes out of M4's scope) until `accept`/`accept_short`, then persists `Asset(kind=AUDIO)` + `Asset(kind=SUBTITLE)` (an SRT cue built from the final synthesis's word-boundary data) and sets `Scene.audioStatus`/`selectedAudioId`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (`normalizeBurmeseText`), Task 2 (`decideFitAction`, `voFitSchema`), Task 3 (`getTTSProviders`)
## Read first
`apps/worker/src/processors/sceneImage.ts` (the exact RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish + S3-upload + dedupe pattern to repeat for audio), `packages/core/src/pipeline/llmJsonWithRepair.ts` (used here for the VO-Fitter call, same one-shot-repair wrapper `storyPlan.ts` uses for its own LLM call — `MockLLMProvider` stands in, no real OpenAI adapter per the established M2 decision), docs/spec/ARCHITECTURE.md §6.1 ("VO must end by `duration_sec − 0.3s`")
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-01.md):
- `normalizeBurmeseText(text: string): { normalized: string; wasZawgyi: boolean }` -- exported from `@storyreel/core` root (`packages/core/src/types/index.ts`). Output is TTS input only; callers keep the original text for subtitles.
- Output may contain literal `<pause:long>` / `<pause:short>` tokens in place of `။`/`၊` -- a later TTS-input builder must either convert these to SSML `<break>` tags or strip them before any non-TTS use.
- Digit runs become space-separated Burmese digit words (digit-by-digit, not grouped cardinals).
(cut - the rest is in the receipt)
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-02.md):
- `voFitSchema: ZodType<{ voiceover: string }>` and `buildVoFitterSystemPrompt(): string`, exported from `@storyreel/core` root (via `schemas`/`types` index). The prompt string is static; the caller must still send `{ voiceover, measured_seconds, max_seconds, max_units, unit_name, scene_context }` as the `input` per AGENT_PROMPTS.md §4, and substitute `{language_name}` itself if the literal prompt text needs it filled (this task does not interpolate it).
(cut - the rest is in the receipt)
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-03.md):
- `getTTSProviders(prisma, deps?): Promise<TTSProvider[]>` (`apps/worker/src/providers/ttsProviders.ts`) — `MOCK_PROVIDERS=true`→`[MockTTSProvider]`; else `[...wrapped-azure (priority asc), EdgeTTSProvider]`. Pass straight to a future `runWithProviders` call for the TTS job.
- `AzureTTSProvider`/`EdgeTTSProvider` both implement `TTSProvider` (`packages/core/src/providers/types.ts`): `synthesize({text, voice, ratePercent, format}, ctx) -> {audio, durationSec, words}`. `words[].start/end` are seconds.
(cut - the rest is in the receipt)
## Files allowed
- apps/worker/src/processors/ttsFitCheck.ts
- ttsFitCheck.test.ts
- apps/worker/src/index.ts
- apps/web/src/app/api/projects/[id]/scenes/run/route.ts
- apps/web/src/app/api/projects/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-04.md (base checkout only)
## Change
- [ ] `scenes/run/route.ts`: widen `bodySchema.stages` to `z.array(z.union([z.literal("image"), z.literal("audio")]))`; for scenes selected with `"audio"` in `stages`, set `Scene.audioStatus="QUEUED"`, create+enqueue one `Job{type:"TTS"}` per scene (idempotency key `sha256("TTS:${sceneId}")`, `force`/`forceRegenerate` support mirroring M3 Task 4/7's fix — a retry should always produce new audio) onto a `tts` BullMQ queue (add `getTtsQueue()` to `queueClient.ts`, same singleton shape, learning M3's lesson: `connection` optional, never a default-parameter expression)
- [ ] `ttsFitCheck.ts`: payload `{ jobId, projectId, sceneId, forceRegenerate? }`; loads `Scene` + `Project` (for `language`, `voiceId`, `speechRate`); `normalizeBurmeseText(scene.voiceover)`; computes `inputHash` (voice+normalized-text+ratePercent, same sha256-join-"|" convention as Tasks 4/6 of M3) and dedupes against `Asset(kind=AUDIO, sceneId, inputHash)` first (skipped when `forceRegenerate`); else loops: `getTTSProviders` + `runWithProviders({jobKind:"tts", ...})` to synthesize at the current `ratePercent`, measure `durationSec` against `scene.durationSec - 0.3`, call `decideFitAction` — on `rate_up` re-synthesize at the new rate; on `shorten` call `callWithRepair`-free single `MockLLMProvider.json` against `voFitSchema` (no repair needed, the VO Fitter's own schema is trivial) to get a new `voiceover`, persist that onto `Scene.voiceover` (marking the scene edited, per §6.3 point 2: "Mark the scene so the user sees the text changed" — reuse the existing `imagePrompt`-edit precedent's lack of a dedicated "edited" flag; a `JobEvent` of level `info`/message `"VO_SHORTENED"` naming the old/new text is this milestone's version of that marker, consistent with how `DURATION_BUDGET_EXCEEDED`/`VO_BUDGET_EXCEEDED` already surface scene-level warnings via JobEvent rather than a new schema field) and re-synthesize; on `extend_scene`, stop the loop and emit a `JobEvent` warning `"SCENE_EXTEND_NEEDED"` (not implemented — out of M4 scope, needs EDL/timeline work from M6) then persist the current audio as a flagged take; on `accept`/`accept_short`, stop
- [ ] builds a per-scene SRT cue (`001\n00:00:00,000 --> 00:00:0X,XXX\n{voiceover}\n`) from the final synthesis's `words` array (start/end of the whole utterance), uploads `Asset(kind=SUBTITLE, mime="application/x-subrip")` alongside `Asset(kind=AUDIO)`; sets `Scene.audioStatus="SUCCEEDED"`, `Scene.selectedAudioId` auto-set if unset (same "first generation auto-selects" precedent as M3's `selectedImageId`)
- [ ] same RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish contract as `sceneImage.ts`, including setting `Scene.audioStatus="FAILED"` on a real error in the catch block (learning M3's finding directly this time, not after a review catches it)
## Test / evidence
integration test seeding a `Scene` whose `voiceover` fits within budget on the first synthesis (asserts `Asset(kind=AUDIO)` + `Asset(kind=SUBTITLE)` persisted, `audioStatus="SUCCEEDED"`, exactly one provider call); a second scene whose mock-synthesized duration is deliberately set to overrun so the fit loop exercises at least a `rate_up` step (asserts a second provider call at the adjusted rate, and the eventual `SUCCEEDED` outcome); a third proving `forceRegenerate` bypasses dedupe (two forced calls each produce a new Asset version, mirroring M3's own regression test for this)
## Command
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Proof
worker + web suites green
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Done when
running `scenes/run {stages:["audio"]}` for a project ends with an `Asset(kind=AUDIO)` + `Asset(kind=SUBTITLE)` per scene and `Scene.audioStatus="SUCCEEDED"`; a scene whose mock audio overruns its budget is proven to exercise at least one fit-strategy step before succeeding; `Scene.audioStatus` reaches `"FAILED"` on a real processing error (no post-hoc review fix needed this time).
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m4-voice-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m4-voice-t4
