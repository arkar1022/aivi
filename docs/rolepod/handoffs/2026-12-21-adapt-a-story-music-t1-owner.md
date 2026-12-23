# Task 1: MUSIC_CUE` job type + director-LLM cue generation
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-music.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t1-music-cue-job .worktrees/plan-adapt-story-t1-music-cue-job` — cd there for every command; the name says which task it holds
## Goal
`JobType.MUSIC_CUE` enum value + additive migration; new `apps/worker/src/processors/musicCue.ts` with a system prompt (modeled on `storyPlan.ts`'s `buildSystemPrompt`/`callWithRepair` pattern) that takes the project's finalized scene list + mood/genre/tone and returns one or more music cues: `{ mood_genre: string, placement: "whole_piece" | { start_sec: number, end_sec: number }, loudness_intent: "background" | "prominent" }[]`, via the existing `FallbackLLMProvider`. No search/download yet — this task stops at validated cue output.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`apps/worker/src/processors/storyPlan.ts` (full — the `buildSystemPrompt`/`storyPlanJsonSchema`/`callWithRepair`/`processStoryPlan` pattern to copy), `packages/db/prisma/schema.prisma` lines 85-96 (`JobType` enum)
## Files allowed
- packages/db/prisma/schema.prisma
- packages/db/prisma/migrations/
- apps/worker/src/processors/musicCue.ts
- apps/worker/src/processors/musicCue.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-01.md (base checkout only)
## Change
add the enum value and migration; write `musicCuePayloadSchema` (`{ jobId, projectId }`, same shape as `storyPlanPayloadSchema`); write the cue JSON schema + zod type; write `buildSystemPrompt()` instructing mood/genre + placement + loudness only, explicitly never a specific track/artist/URL (per the spec's Non-goals); `processMusicCue()` loads the project + its `Scene[]`, calls the LLM via `callWithRepair`, and returns the validated cue list (persisted nowhere yet — Task 3 consumes the return value directly within the same job run, since the search/download step is this same processor's continuation per the spec's Chosen approach, not a second job type).
## Test / evidence
unit test with a `MockLLMProvider` fixture asserting the returned cues match the schema and that the system prompt text never asks for a specific track name/URL.
## Command
`cd packages/db && npx prisma migrate dev --name music_cue_job_type && cd ../../apps/worker && pnpm vitest run src/processors/musicCue.test.ts`
## Proof
the new test passing, plus `musicCue.test.ts`'s cue-schema validation case.
## Done when
migration applies cleanly, test passes, `tsc --noEmit` clean for `apps/worker`.
## On fail
compare the cue JSON schema against `storyPlanJsonSchema`'s own `additionalProperties: false` pattern — a missing `required` entry is the usual `callWithRepair` failure mode.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t1-music-cue-job, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-01.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-music-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's Command fails → fix within this task before starting the next (strict sequential order; no parallel tracks in this phase).
Agent: owner-2026-12-21-adapt-a-story-music-t1
