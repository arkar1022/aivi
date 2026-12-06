# Task 2: Real STORY_PLAN processor
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m2-story.md · Spec: ARCHITECTURE.md §4.1, §4.3, §5, §6.1, §11, §13, §15 (M2 scope); AGENT_PROMPTS.md §2 (Story Planner), §3 (Scene Writer). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
The `story` queue's STORY_PLAN branch builds the real AGENT_PROMPTS.md §2 system prompt + user input from `Project` + `ReferenceImage` rows, validates/repairs the LLM's output against `storyPlanSchema`, persists `Project.story` + creates `Character` rows, and sets `Project.status = "STORY_READY"`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (`storyPlanSchema`, `llmJsonWithRepair`, extended `characterSchema`)
## Read first
`apps/worker/src/processors/mockStoryPlan.ts` (the exact pattern being replaced: `safeAppendJobEvent`, the catch-and-rethrow shape, `placeholderContext()`), `apps/worker/src/index.ts` (how the `story` queue Worker is wired today), `packages/core/src/schemas/storyPlan.ts` (Task 1's contract)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-01.md):
- `characterSchema`: `nameEn: string`, `personality: string`, `voiceHint: string | null | undefined`, `referenceImageIds: string[]` (defaults `[]`).
- `sceneSchema`: `act: number`, `settingSlug: string | null | undefined`, `shotType` (new `shotTypeSchema` enum export, required), `mood: string` (required), `sfxHint`/`continuityNote: string | null | undefined`.
- `buildStoryPlanSchema({ sceneCount, referenceImageIds }): ZodEffects<...>` — call per-request with the project's known `scene_count` and uploaded reference image ids; throws `ZodError` on any of the §2 server checks.
(cut - the rest is in the receipt)
## Files allowed
- apps/worker/src/processors/storyPlan.ts
- apps/worker/src/processors/storyPlan.test.ts
- apps/worker/src/processors/mockStoryPlan.ts
- apps/worker/src/processors/mockStoryPlan.test.ts
- apps/worker/src/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-02.md (base checkout only)
## Change
- [ ] `storyPlan.ts`: payload schema `{ jobId: string; projectId: string }` (unchanged shape); loads `Project` + its `ReferenceImage[]` via Prisma; builds the AGENT_PROMPTS.md §2 system prompt (interpolating `target_seconds`/`scene_count = ceil(targetSeconds/5)`/`max_characters=10`/`language_name`/`audience` etc.) and user input exactly as §2's example; seeds `MockLLMProvider` with a schema-valid fixture built from the input (same seeding pattern M1 used, now matching the real `story_plan` shape) since `MOCK_PROVIDERS=true`
- [ ] calls `callWithRepair` against `storyPlanSchema`; on success, in one Prisma transaction: `prisma.project.update({ story: result, status: "STORY_READY" })` + `prisma.character.createMany` from `result.characters` (slug/name/nameEn/role/description/personality/visualAnchor/imagePrompt/voiceHint/referenceImageIds, `order` = array index)
- [ ] keeps the exact `safeAppendJobEvent` RUNNING/SUCCEEDED/FAILED + SSE-publish shape `mockStoryPlan.ts` already has (including: any thrown error gets a FAILED event with `errorCode` = `ProviderError.code` or `"UNKNOWN"`, FAILED publish is independently try/caught, original error always rethrown) — this is M1's already-reviewed error-handling contract, not something to redesign
- [ ] `index.ts`: the `story` queue Worker's job callback reads `job.data.type` (STORY_PLAN vs SCENE_SCRIPT, Task 3 adds the second branch) and dispatches to the matching processor
## Test / evidence
integration test (same live-Postgres/Redis style as `mockStoryPlan.test.ts`) — seed a `Project` + 2 `ReferenceImage` rows, run the processor, assert: `Character` rows created matching the fixture's slugs/fields, `Project.status === "STORY_READY"`, `Project.story` persisted, JobEvent sequence `["RUNNING","SUCCEEDED"]`; a second test for the FAILED path (`llm.queueError`) asserting `["RUNNING","FAILED"]` + no `Character` rows created
## Command
`pnpm --filter @storyreel/worker test`
## Proof
the worker suite passes against live Postgres+Redis
`pnpm --filter @storyreel/worker test`
## Done when
`pnpm --filter @storyreel/worker test` is green; a project with `targetSeconds=60` and a queued STORY_PLAN job ends with 1-10 `Character` rows and `status="STORY_READY"`.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m2-story-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m2-story-t2
