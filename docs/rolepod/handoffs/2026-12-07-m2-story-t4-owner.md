# Task 4: Pricing config + project state/estimate routes
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m2-story.md · Spec: ARCHITECTURE.md §4.1, §4.3, §5, §6.1, §11, §13, §15 (M2 scope); AGENT_PROMPTS.md §2 (Story Planner), §3 (Scene Writer). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`GET /api/projects/:id` (full state: project + characters + scenes + references), `PATCH /api/projects/:id` (update setup fields, optimistic lock on `version`), `GET /api/projects/:id/estimate` (cost/time estimate per ARCHITECTURE §13's formula).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (extended schemas) — independent of Tasks 2/3's pipeline logic; estimate math only needs counts, not real generation
## Read first
`apps/web/src/app/api/projects/route.ts` (POST pattern: `createProjectInputSchema`, session/validation shape), `apps/web/src/lib/requireProjectAccess.ts` (reuse `requireProjectOwner` for all 3 new handlers), ARCHITECTURE.md §13 (formula and unit prices, already quoted below)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-01.md):
- `characterSchema`: `nameEn: string`, `personality: string`, `voiceHint: string | null | undefined`, `referenceImageIds: string[]` (defaults `[]`).
- `sceneSchema`: `act: number`, `settingSlug: string | null | undefined`, `shotType` (new `shotTypeSchema` enum export, required), `mood: string` (required), `sfxHint`/`continuityNote: string | null | undefined`.
- `buildStoryPlanSchema({ sceneCount, referenceImageIds }): ZodEffects<...>` — call per-request with the project's known `scene_count` and uploaded reference image ids; throws `ZodError` on any of the §2 server checks.
(cut - the rest is in the receipt)
## Files allowed
- packages/core/src/pricing/pricing.ts
- pricing.test.ts
- packages/core/src/schemas/index.ts
- apps/web/src/app/api/projects/[id]/route.ts
- apps/web/src/app/api/projects/[id]/estimate/route.ts
- apps/web/src/app/api/projects/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-04.md (base checkout only)
## Change
- [ ] `pricing.ts`: `PRICING = { sceneImageUsd: 0.07, videoClipUsd: 0.08, characterImageUsd: 0.07, llmPerProjectUsd: 0.03 }` (§13's own numbers; `videoClipUsd` uses the midpoint of its $0.05-$0.10 range, documented inline as a placeholder "keep in a pricing config table" per §13's own instruction) and `estimateProject({ sceneCount, characterCount }): { costUsd: number; timeSeconds: number }` implementing `estimate = Σ(scene_count × unit prices) + characters × image price` and `time = ceil(scenes / available_video_slots) × avg_clip_time + image phase` (`available_video_slots` and `avg_clip_time` as named constants, e.g. 4 slots / 60s avg — M5's real scheduler will supersede this estimate, not replace its formula)
- [ ] `[id]/route.ts` GET: `requireProjectOwner`, `prisma.project.findUnique({ include: { characters, scenes, references: true } })`, 404 via the same helper; PATCH: `requireProjectOwner`, body validated against `createProjectInputSchema.partial()` (Task 4 reuses Task "projects/route.ts"'s existing exported schema) plus a required `version: z.number().int()`, `prisma.project.update({ where: { id, version: body.version }, data: { ...fields, version: { increment: 1 } } })` — a Prisma `update` whose `where` no longer matches (stale version) throws `P2025`, mapped to `409 VERSION_CONFLICT`
- [ ] `estimate/route.ts` GET: `requireProjectOwner`, counts `characters`/`scenes` (falling back to `Math.ceil(project.targetSeconds/5)` as `sceneCount` when no `Scene` rows exist yet, so the estimate is useful even before SCENE_SCRIPT has run), calls `estimateProject`, returns `{ costUsd, timeSeconds }`
## Test / evidence
`pricing.test.ts` — exact numeric assertions for a known scene/character count; route tests in `projects/route.test.ts` — GET full state (200, shape, 404 cross-user), PATCH version-match (200) and version-mismatch (409), estimate GET before and after `Scene` rows exist
## Command
`pnpm --filter @storyreel/core test && pnpm --filter @storyreel/web test`
## Proof
`pnpm --filter @storyreel/web test` and `pnpm --filter @storyreel/core test` both green
`pnpm --filter @storyreel/core test && pnpm --filter @storyreel/web test`
## Done when
`GET /api/projects/:id` returns full state for the owner and 404 for a non-owner; `PATCH` with a stale `version` returns 409; `GET .../estimate` returns a positive `costUsd`/`timeSeconds` both before and after scenes exist.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m2-story-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m2-story-t4
