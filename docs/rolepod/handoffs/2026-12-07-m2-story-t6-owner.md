# Task 6: Story + character review/edit screen
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m2-story.md · Spec: ARCHITECTURE.md §4.1, §4.3, §5, §6.1, §11, §13, §15 (M2 scope); AGENT_PROMPTS.md §2 (Story Planner), §3 (Scene Writer). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`/projects/[id]/story` shows the generated title/logline/synopsis/style and the character list, lets the user edit each character's `name`/`description`/`imagePrompt` fields, a "Generate story" button (calls `POST /api/projects/:id/story/generate` if `status==="DRAFT"`) and an "Approve characters" button that sets `status="CHARACTERS_READY"` and triggers `POST /api/projects/:id/scenes/generate`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 2 (`Character` rows / `STORY_READY` status to display), Task 4 (`GET /api/projects/:id` to hydrate the page)
## Read first
`apps/web/src/app/api/projects/[id]/story/generate/route.ts` (ownership + idempotent-enqueue pattern), Task 4's `[id]/route.ts` PATCH (the version-check pattern this PATCH copies for a single character), `apps/web/src/app/api/projects/[id]/events/route.ts` (the SSE client this page's "Generate story" button should listen to for progress, reusing the existing `EventSource` contract — no new SSE wiring)
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-02.md):
- `storyPlanPayloadSchema`/`processStoryPlan(payload, { prisma, llm: MockLLMProvider, publisher })` in `apps/worker/src/processors/storyPlan.ts` — `llm` is typed `MockLLMProvider` (not the generic `LLMProvider`), since this processor calls `llm.queueResult()` itself.
- `@storyreel/core` now exports `callWithRepair`, `LLMJsonRequest`, `CallWithRepairOpts` from its package root (`packages/core/src/types/index.ts`) — Task 3 (SCENE_SCRIPT) can import them the same way.
(cut - the rest is in the receipt)
Handoff of Task 4 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-04.md):
- `estimateProject({ sceneCount, characterCount }): { costUsd: number; timeSeconds: number }` and `PRICING` — exported from `@storyreel/core` root (`packages/core/src/types/index.ts`).
- `GET /api/projects/:id` → `{ project }` with `characters`/`scenes`/`references` arrays included; 404 (not 403) for a non-owner.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/api/projects/[id]/characters/[cid]/route.ts
- apps/web/src/app/api/projects/[id]/characters/[cid]/route.test.ts
- apps/web/src/app/projects/[id]/story/page.tsx
- apps/web/src/app/projects/[id]/story/StoryReview.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-06.md (base checkout only)
## Change
- [ ] `characters/[cid]/route.ts` PATCH: `requireProjectOwner` on the character's `projectId`, body `characterSchema.pick({ name, description, imagePrompt, visualAnchor }).partial()`, `prisma.character.update`
- [ ] "Approve characters" action (a route handler or server action in `story/page.tsx`'s own tree, owner's choice): `prisma.project.update({ status: "CHARACTERS_READY" })` then calls the existing `scenes/generate` enqueue, in one request
- [ ] `StoryReview.tsx`: renders `GET /api/projects/:id`'s characters as editable cards (PATCHing on blur/save), subscribes to `/api/projects/:id/events` while `status==="DRAFT"` or a STORY_PLAN job is in flight to show live progress, re-fetches full state on a `SUCCEEDED`/`FAILED` SSE message
## Test / evidence
route test for `characters/[cid]` PATCH (200 + persisted change, 404 cross-user via `requireProjectOwner` — same assertion shape as existing `references`/`story/generate` cross-user tests); page itself follows Task 5's E2E-flow exemption (no dedicated page test, `tsc --noEmit` floor)
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite + typecheck both clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
editing a character's `imagePrompt` persists and survives a reload; clicking "Approve characters" moves `status` to `CHARACTERS_READY` and a SCENE_SCRIPT job appears `QUEUED`.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-06.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m2-story-task6-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-06.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m2-story-t6
