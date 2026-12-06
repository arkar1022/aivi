# Task 5: Setup wizard UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m2-story.md · Spec: ARCHITECTURE.md §4.1, §4.3, §5, §6.1, §11, §13, §15 (M2 scope); AGENT_PROMPTS.md §2 (Story Planner), §3 (Scene Writer). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`/projects/new` — a single-page form collecting brief/style/layout/genre/audience/targetSeconds/characterNotes, posting to the existing `POST /api/projects`, then letting the user attach reference images (existing `POST /api/projects/:id/references`) before redirecting to the project's review page.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none structurally (only needs M1's existing `POST /api/projects` + `references` routes), but sequenced here so review builds on a working creation flow
## Read first
`apps/web/src/app/api/projects/route.ts` (`createProjectInputSchema` — the exact field set and which are optional), `apps/web/src/app/admin/credentials/page.tsx` (existing server-component page style in this repo, for layout/Tailwind conventions), `apps/web/src/app/api/projects/[id]/references/route.ts` (presign contract the upload step calls)
## Files allowed
- apps/web/src/app/projects/new/page.tsx
- apps/web/src/app/projects/new/NewProjectForm.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-05.md (base checkout only)
## Change
- [ ] `page.tsx`: server component requiring a session (redirect to sign-in if absent, matching `admin/credentials/page.tsx`'s pattern), renders `<NewProjectForm />`
- [ ] `NewProjectForm.tsx`: a plain controlled form (no new form-library dependency) for every required `createProjectInputSchema` field plus the optional ones as a collapsible "advanced" section (`stylePreset`, `tone`, `characterNotes`, `language`, `voiceId`, `speechRate`, `budgetCapUsd`); on submit, `POST /api/projects`, then on success show a file input that presigns + PUTs each selected reference image via the existing route, then navigates to `/projects/{id}/story`
## Test / evidence
this is a user-visible E2E flow with no existing page-test harness in the repo (M1 built none) — per plan convention it gets no dedicated task-level test; `tsc --noEmit` is the mechanical floor, and the milestone's QA/Ship pass drives it once in a real browser
## Command
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
typecheck clean
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
typecheck is clean and a manual run (Ship-time QA) creates a project, uploads a reference image, and lands on `/projects/{id}/story` with no console error.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-05.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m2-story-task5-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-05.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m2-story-t5
