# Task 3: wire cues → search → `MUSIC` asset + `EdlMusicClip`, graceful no-match
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-music.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t3-wire-cues-search .worktrees/plan-adapt-story-t3-wire-cues-search` — cd there for every command; the name says which task it holds
## Goal
`musicCue.ts`'s `processMusicCue()` extended: for each validated cue, calls `musicSearch.searchTrack(cue.mood_genre)`; on a match, `downloadTrack()`s it, uploads it to storage, creates an `Asset(kind: "MUSIC", source: "GENERATED")` row with `params` recording `{ title, artist, source: "archive.org", license }`, and pushes a corresponding `EdlMusicClip` (reusing `edlMusicClipSchema` unchanged) onto `Project.edl` at the cue's placement; on no match or a download failure, logs a warning and skips that cue's clip — the job still succeeds as long as at least the cue-generation step succeeded (a project may end up with partial or no music, never a failed job).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (consumes its cue output), Task 2 (consumes `searchTrack`/`downloadTrack`)
## Read first
`packages/core/src/schemas/edl.ts` lines 56-65 (`edlMusicClipSchema`), the `Asset` model in `packages/db/prisma/schema.prisma` lines 282-303, an existing asset-creation processor's storage-upload call (e.g. `apps/worker/src/processors/sceneImage.ts`'s upload-to-MinIO pattern) for the exact client/call to copy, `apps/worker/src/index.ts`'s existing `job.data.type` switch (the `"STORY_PLAN"` branch around line 202) for the RUNNING/SUCCEEDED/FAILED JobEvent + status-update pattern every other job type follows
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-01.md):
- `processMusicCue(payload: MusicCuePayload, deps: { prisma, llm })` returns `Promise<{ cues: MusicCue[] }>` (`MusicCue = { mood_genre: string; placement: "whole_piece" | { start_sec: number; end_sec: number }; loudness_intent: "background" | "prominent" }`), exported from `apps/worker/src/processors/musicCue.ts`.
- Nothing is persisted yet — the next task must consume the returned `cues` array directly within its own job-run continuation (same `MUSIC_CUE` job, not a second job type) if it wants the data to survive past the function call.
(cut - the rest is in the receipt)
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-02.md):
- `searchTrack(query: string): Promise<{identifier, title, artist, licenseUrl} | null>` — never throws.
- `downloadTrack(identifier: string): Promise<Buffer>` — throws on manifest/HTTP failure; call only after a non-null `searchTrack` match.
- Both exported from `packages/core/src/media/musicSearch.ts`; no other module exports touched.
## Files allowed
- apps/worker/src/processors/musicCue.ts
- apps/worker/src/processors/musicCue.test.ts
- apps/worker/src/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-03.md (base checkout only)
## Change
extend `processMusicCue()` per Delivers above; `EdlMusicClip.id` generated via `randomUUID()` matching every other EDL-entity-id pattern in this codebase. Also wire `JobType.MUSIC_CUE` into `apps/worker/src/index.ts`'s dispatcher switch (Task 1 built `processMusicCue()` as a plain function with no queue wiring yet — this was missed in the original task split and is added here since Task 4's route needs a real dispatcher branch to enqueue against).
## Test / evidence
`musicCue.test.ts` cases: (1) a successful cue → search → download path ends with one `Asset` row and one `EdlMusicClip` pushed, `Asset.params` carrying title/artist/source/license; (2) a cue whose search returns `null` → the job still succeeds with `tracks.music` simply missing that cue's clip (per the spec's Success criteria).
## Command
`cd apps/worker && pnpm vitest run src/processors/musicCue.test.ts`
## Proof
the two cases above, passing.
## Done when
both cases pass; the full `musicCue.test.ts` suite (Task 1 + Task 3's cases) green; `tsc --noEmit` clean.
## On fail
check the no-match path is a `try`/`catch` around the search+download+upload block per cue, not around the whole job — a thrown error inside one cue's handling must never abort the other cues or fail the job.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t3-wire-cues-search, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-03.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-music-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's Command fails → fix within this task before starting the next (strict sequential order; no parallel tracks in this phase).
Agent: owner-2026-12-21-adapt-a-story-music-t3
