# Task 3: Real SCENE_SCRIPT processor + enqueue route
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m2-story.md · Spec: ARCHITECTURE.md §4.1, §4.3, §5, §6.1, §11, §13, §15 (M2 scope); AGENT_PROMPTS.md §2 (Story Planner), §3 (Scene Writer). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/scenes/generate` enqueues a chunked SCENE_SCRIPT job; the `story` queue's SCENE_SCRIPT branch generates scenes in chunks of 15 (carrying the previous chunk's last 2 scenes for continuity per AGENT_PROMPTS §3), validates duration/VO-budget/character-ref/index-contiguity server-side, repairs once, persists `Scene` rows, and sets `Project.status = "SCENES_READY"`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (`sceneBatchSchema`, `burmeseSyllables`, extended `sceneSchema`), Task 2 (`Character` rows must exist; the `story` queue dispatcher Task 2 builds gets its second branch here)
## Read first
`apps/web/src/app/api/projects/[id]/story/generate/route.ts` (exact pattern to copy: idempotency key, `requireProjectOwner`, `getStoryQueue`), `apps/web/src/lib/queueClient.ts` (`getStoryQueue` — reused as-is, same queue, no new queue client needed), `packages/core/src/schemas/sceneBatch.ts` (Task 1's contract)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-01.md):
- `characterSchema`: `nameEn: string`, `personality: string`, `voiceHint: string | null | undefined`, `referenceImageIds: string[]` (defaults `[]`).
- `sceneSchema`: `act: number`, `settingSlug: string | null | undefined`, `shotType` (new `shotTypeSchema` enum export, required), `mood: string` (required), `sfxHint`/`continuityNote: string | null | undefined`.
- `buildStoryPlanSchema({ sceneCount, referenceImageIds }): ZodEffects<...>` — call per-request with the project's known `scene_count` and uploaded reference image ids; throws `ZodError` on any of the §2 server checks.
(cut - the rest is in the receipt)
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-02.md):
- `storyPlanPayloadSchema`/`processStoryPlan(payload, { prisma, llm: MockLLMProvider, publisher })` in `apps/worker/src/processors/storyPlan.ts` — `llm` is typed `MockLLMProvider` (not the generic `LLMProvider`), since this processor calls `llm.queueResult()` itself.
- `@storyreel/core` now exports `callWithRepair`, `LLMJsonRequest`, `CallWithRepairOpts` from its package root (`packages/core/src/types/index.ts`) — Task 3 (SCENE_SCRIPT) can import them the same way.
(cut - the rest is in the receipt)
## Files allowed
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/sceneScript.test.ts
- apps/worker/src/index.ts
- apps/web/src/app/api/projects/[id]/scenes/generate/route.ts
- apps/web/src/app/api/projects/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-03.md (base checkout only)
## Change
- [ ] `scenes/generate/route.ts`: same shape as `story/generate/route.ts` — auth, `requireProjectOwner`, idempotency key `sha256("SCENE_SCRIPT:${projectId}")`, create a `Job{type:"SCENE_SCRIPT"}` row, `queue.add("story-job", { jobId, projectId, type: "SCENE_SCRIPT" })`
- [ ] `sceneScript.ts`: loads `Project` (for `story`, `targetSeconds`, `language`) + all `Character` rows; loops `from = 1` in steps of `SCENE_CHUNK = 15` up to `scene_count = ceil(targetSeconds/5)`, each iteration building the §3 system prompt + user input (including `previous_scenes` = last 2 persisted `Scene` rows, `[]` on the first chunk) and seeding a matching mock fixture
- [ ] calls `callWithRepair` per chunk against `sceneBatchSchema`; additionally validates server-side per chunk: VO budget via `countBurmeseSyllables(scene.voiceover) <= VO_MAX_UNITS_PER_SCENE` (overrun scenes are flagged, not auto-repaired again — AGENT_PROMPTS §3's own note: "overruns ... flagged" — set that scene's `imageStatus` left `PENDING` but push a `JobEvent` warning naming the scene index); persists each chunk's `Scene` rows immediately (so a later chunk's failure doesn't lose earlier chunks)
- [ ] after the last chunk: `prisma.project.update({ status: "SCENES_READY" })`; same RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish contract as Task 2 (reuse `safeAppendJobEvent`, extracted to a small shared helper used by both processors if that's a one-line import, not a new abstraction)
## Test / evidence
integration test seeding a `Project` + `Character` rows with `targetSeconds` forcing 2 chunks (e.g. 85s → 17 scenes → chunks of 15 + 2), asserting all 17 `Scene` rows persisted in index order, the second chunk's request carried the first chunk's last 2 scenes, and `status === "SCENES_READY"`; a route test for `scenes/generate`'s idempotency + 404-on-not-owned, matching `story/generate`'s existing test shape
## Command
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Proof
both suites green
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Done when
a project with `targetSeconds=85` and a queued SCENE_SCRIPT job ends with exactly 17 `Scene` rows and `status="SCENES_READY"`; the chunked continuity context is observed in the second chunk's recorded LLM input.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m2-story-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m2-story-t3
