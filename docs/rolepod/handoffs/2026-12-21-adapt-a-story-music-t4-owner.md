# Task 4: API route to trigger `MUSIC_CUE`
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-music.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t4-api-route-trigger .worktrees/plan-adapt-story-t4-api-route-trigger` — cd there for every command; the name says which task it holds
## Goal
`POST /api/projects/:id/music/generate` enqueues a `Job{type: "MUSIC_CUE"}` for the project, modeled directly on the existing `POST /api/projects/:id/characters/generate` route's auth/ownership/idempotency-key pattern.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
Task 3 (the job must do real work before exposing a route to trigger it)
## Read first
`apps/web/src/app/api/projects/[id]/characters/generate/route.ts` (full — the auth/ownership-check/idempotency-key/enqueue pattern to copy)
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-03.md):
- `JobType.MUSIC_CUE` now dispatches on the existing `"story"` BullMQ queue (`apps/worker/src/index.ts`), calling `processMusicCue({ jobId, projectId }, { prisma, llm })` — Task 4's enqueue route should `queues.story.add(...)` with `{ type: "MUSIC_CUE", jobId, projectId }`, same shape as a `STORY_PLAN`/`SCENE_SCRIPT` job.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/api/projects/[id]/music/generate/route.ts
- apps/web/src/app/api/projects/[id]/music/generate/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-04.md (base checkout only)
## Change
copy the characters/generate route's shape: session auth, project-ownership check, an idempotency key scoped `MUSIC_CUE:${projectId}`, enqueue onto the `story` queue (same queue `STORY_PLAN`/`SCENE_SCRIPT` use, per the worker dispatcher's existing `job.data.type` switch).
## Test / evidence
route test: an authenticated owner's POST enqueues exactly one `MUSIC_CUE` job; a non-owner's POST gets 403/404 (matching the characters/generate route's own existing ownership-check test).
## Command
`cd apps/web && pnpm vitest run src/app/api/projects/[id]/music/generate/route.test.ts`
## Proof
the two cases above, passing.
## Done when
both cases pass, `tsc --noEmit` clean for `apps/web`.
## On fail
check the worker dispatcher's `job.data.type` switch in `apps/worker/src/index.ts` actually routes `"MUSIC_CUE"` to `processMusicCue` — a route that enqueues correctly but a dispatcher that doesn't recognize the type fails silently in the worker logs, not the route test.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t4-api-route-trigger, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-04.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-music-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's Command fails → fix within this task before starting the next (strict sequential order; no parallel tracks in this phase).
Agent: owner-2026-12-21-adapt-a-story-music-t4
