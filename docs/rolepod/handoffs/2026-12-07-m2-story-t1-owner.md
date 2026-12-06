# Task 1: Shared schemas, migration, and LLM pipeline primitives
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m2-story.md · Spec: ARCHITECTURE.md §4.1, §4.3, §5, §6.1, §11, §13, §15 (M2 scope); AGENT_PROMPTS.md §2 (Story Planner), §3 (Scene Writer). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
Full `story_plan`/`scene_batch` Zod contracts, extended `Character`/`Scene` rows to hold their new fields, a reusable "call LLM, validate, repair-once-on-failure" helper, and a Burmese syllable-count VO-budget helper — everything Tasks 2-4 build on.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/db/prisma/schema.prisma` (Character/Scene models, §5), `packages/core/src/schemas/character.ts` + `scene.ts` (pattern to extend), `packages/core/src/providers/mock/mockLLMProvider.ts` (how `json()`/`ProviderError` already work — the repair helper wraps this, it does not replace it)
## Files allowed
- packages/db/prisma/schema.prisma
- packages/core/src/schemas/character.ts
- character.test.ts
- packages/core/src/schemas/scene.ts
- scene.test.ts
- packages/core/src/schemas/storyPlan.ts
- storyPlan.test.ts
- packages/core/src/schemas/sceneBatch.ts
- sceneBatch.test.ts
- packages/core/src/schemas/index.ts
- packages/core/src/pipeline/llmJsonWithRepair.ts
- llmJsonWithRepair.test.ts
- packages/core/src/text/burmeseSyllables.ts
- burmeseSyllables.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-01.md (base checkout only)
## Change
- [ ] `schema.prisma`: add nullable `Character` fields `nameEn String?`, `personality String?`, `voiceHint String?`, `referenceImageIds String[] @default([])`; add `Scene` fields `act Int?`, `settingSlug String?`, `shotType String?`, `mood String?`, `sfxHint String?`, `continuityNote String?` — all additive and nullable/defaulted, no existing column touched, applied via `prisma db push` (no migration file, matching M1)
- [ ] `character.ts`/`character.test.ts`: add the 4 new fields to `characterSchema` (`nameEn: z.string()`, `personality: z.string()`, `voiceHint: z.string().nullable().optional()`, `referenceImageIds: z.array(z.string()).default([])`), round-trip test covering them
- [ ] `scene.ts`/`scene.test.ts`: add the 6 new fields (`act: z.number().int()`, `settingSlug: z.string().nullable().optional()`, `shotType` as the AGENT_PROMPTS §3 enum, `mood: z.string()`, `sfxHint`/`continuityNote: z.string().nullable().optional()`), round-trip test covering them
- [ ] `storyPlan.ts`: transcribe AGENT_PROMPTS.md §2's `story_plan` JSON schema into Zod verbatim (title/title_en/logline/synopsis/style_block/characters[]/settings[]/acts[]), plus the §2 server-side checks as a `.superRefine` (characters.length ≤ 10; slugs unique matching `^c([1-9]|10)$`; acts contiguous 1..scene_count — scene_count passed in; no empty prompts)
- [ ] `sceneBatch.ts`: transcribe AGENT_PROMPTS.md §3's `scene_batch` JSON schema verbatim, plus server checks as `.superRefine` (indices exactly the requested `from..to` range, passed in; `duration_sec` in (0, 5]; character slugs exist in the supplied set)
- [ ] `llmJsonWithRepair.ts`: `callWithRepair<T>(llm: LLMProvider, req, ctx, opts: { onRepairInput: (errors: string) => unknown[] }): Promise<T>` — calls `llm.json`, on a Zod/`OUTPUT_INVALID` failure calls once more with `req.input` replaced by `opts.onRepairInput(errorSummary)`, re-validates, and on a second failure throws `ProviderError("OUTPUT_INVALID", ...)` (never a third call) — this is the one piece of behavior AGENT_PROMPTS.md repeats per job type ("auto-repair once"), so it is written once and shared
- [ ] `burmeseSyllables.ts`: `countBurmeseSyllables(text: string): number` (Myanmar syllable-break regex: a syllable cluster is a consonant/independent-vowel optionally followed by combining medials/vowel signs/tone marks — count cluster starts in the Myanmar Unicode block, U+1000-U+109F), plus exported const `VO_MAX_UNITS_PER_SCENE = 14` (ARCHITECTURE §6.1's own placeholder starting point — "calibrate in week 1" is explicitly out of scope for this task; this ships the documented default, not a calibration tool) and `vo_unit_name = "syllables"`
## Test / evidence
unit tests (Vitest), same seam as all existing `packages/core` schema/pipeline tests — round-trip + negative cases for the two new schemas, a repair-success and a repair-then-fail case for `llmJsonWithRepair` (using `MockLLMProvider.queueError`/`queueResult`), a table of known Burmese strings with expected syllable counts for `countBurmeseSyllables`
## Command
`pnpm --filter @storyreel/db build && pnpm --filter @storyreel/core test`
## Proof
`prisma validate` passes and the full core suite is green
`cd packages/db && npx prisma validate && cd ../core && pnpm test`
## Done when
`pnpm --filter @storyreel/core test` is green including the new files; `npx prisma validate` passes; `packages/core`'s existing schema/pipeline tests (character, scene, runWithProviders, credentialScheduler) still pass unchanged.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m2-story-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m2-story-t1
