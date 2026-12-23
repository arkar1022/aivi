# Task 2: archive.org search/download module
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-music.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t2-archive-org-search .worktrees/plan-adapt-story-t2-archive-org-search` — cd there for every command; the name says which task it holds
## Goal
new `packages/core/src/media/musicSearch.ts`: given a mood/genre text query, calls archive.org's `advancedsearch.php` (same method used by hand this session), filters results to CC0/CC-BY/CC-BY-SA licenses only (excluding `by-nc`/`nd`, same exclusion used by hand), returns the best match's metadata (`title`, `artist`/`creator`, `identifier`, `license` URL) or `null` when nothing qualifies; a paired `downloadTrack()` that fetches the matched file's bytes given its archive.org identifier.
## Tier
R2 (one file + test)
Workflow mode: lite (global)
## Blocked by
none (no file overlap with Task 1; both block only Task 3)
## Read first
none in-repo (this is new, standalone logic) — the archive.org query shape already proven by hand this session: `https://archive.org/advancedsearch.php?q=<mood query> AND licenseurl:(*creativecommons*)&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=licenseurl&output=json`
## Files allowed
- packages/core/src/media/musicSearch.ts
- packages/core/src/media/musicSearch.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-02.md (base checkout only)
## Change
implement `searchTrack(query: string): Promise<{ identifier, title, artist, licenseUrl } | null>` and `downloadTrack(identifier: string): Promise<Buffer>`; the license filter rejects any `licenseurl` containing `by-nc` or `/nd` (matching this session's manual exclusion); `searchTrack` returns `null` on zero qualifying results or any network error (never throws) so Task 3 can degrade gracefully.
## Test / evidence
unit tests with a mocked `fetch`: a qualifying CC-BY result returns its metadata; a `by-nc`-only result set returns `null`; a network error returns `null`, not a thrown exception.
## Command
`cd packages/core && pnpm vitest run src/media/musicSearch.test.ts`
## Proof
the three test cases above passing.
## Done when
all three cases pass, `tsc --noEmit` clean for `packages/core`.
## On fail
verify against a real archive.org query by hand first (`curl` the same URL) — the field names in the JSON response (`identifier`, `licenseurl`) are the usual source of a silent empty-result bug.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t2-archive-org-search, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-02.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-music-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's Command fails → fix within this task before starting the next (strict sequential order; no parallel tracks in this phase).
Agent: owner-2026-12-21-adapt-a-story-music-t2
