# Task 2: Muse Realtime Voice spike
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-meta-muse-provider.md · Spec: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/specs/meta-muse-provider-2026-12-21.md
## Worktree
`git worktree add -b meta-muse-provider/b-voice .worktrees/meta-muse-provider-b-voice` — cd there for every command; the name says which track it holds
## Goal
a written finding — can a fixed Burmese script be submitted to Meta's Muse Realtime Voice WebSocket API and produce usable spoken-Burmese audio at all — gating whether Task 4 builds a real adapter or the voice option gets pulled from the picker.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
Task 1 (cross-track edge enters at track B's first task only; the spike itself only needs `META_MUSE_API_KEY`, which Task 1 renames into place)
## Read first
the spec's Open questions section (`docs/rolepod/specs/meta-muse-provider-2026-12-21.md`), Meta's own Model API reference pages reachable from the user's logged-in `dev.meta.ai` account (Voice section) for the actual WebSocket/session protocol
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md):
- `packages/core/src/schemas/project.ts`: `Project.motionProvider` is `z.enum(["auto","muse"]).default("auto")`; `imageProvider` and `ttsEngine` now both accept `"muse"`.
- `packages/db` schema: `Project.motionProvider String @default("auto")`; `SubClipImageSource` enum gained `MUSE_DIRECT` (3rd value, after `SCENE_IMAGE`, `FRESH`).
- Credential provider key for Meta Muse is `"meta_muse"`, seeded from env var `META_MUSE_API_KEY` (single key, no comma-list pool, same pattern as other single-key providers — label `meta_muse-1`).
(cut - the rest is in the receipt)
## Files allowed
(not in plan)
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md (base checkout only)
## Files forbidden
- packages/db/prisma/schema.prisma
- packages/db/prisma/migrations/**
- packages/core/src/schemas/project.ts
- apps/web/src/lib/credentialSeed.ts
- apps/web/src/app/admin/credentials/CredentialsManager.tsx
- apps/worker/.env
- packages/core/src/providers/metaMuse/MuseImageProvider.ts
- packages/core/src/providers/metaMuse/MuseImageProvider.test.ts
- apps/worker/src/providers/imageProviders.ts
- packages/core/src/index.ts
- packages/core/src/providers/metaMuse/MuseVoiceProvider.ts
- packages/core/src/providers/metaMuse/MuseVoiceProvider.test.ts
- apps/worker/src/providers/ttsProviders.ts
- packages/core/src/providers/metaMuse/MuseVideoProvider.ts
- packages/core/src/providers/metaMuse/MuseVideoProvider.test.ts
- packages/core/src/providers/types.ts
- apps/worker/src/providers/videoProviders.ts
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/videoClip.ts
- apps/web/src/app/projects/new/NewProjectForm.tsx
- "muse"
- ttsEngine
- MuseVoiceProvider*
- everything else (an unowned path: touch it and add an Also touched line; a path another owner holds: a NEEDS line, never an edit)
## Change
- [ ] open a Muse Realtime Voice session using `META_MUSE_API_KEY` (read directly from env for this spike — it does not need Task 1's credential row)
- [ ] drive it with one fixed Burmese narration script (reuse a real `voiceover` string already generated in this project's story) and capture the resulting audio
- [ ] record: was it text-drivable with no live human turn, and is the resulting Burmese audio intelligible/usable
## Test / evidence
manual — a saved audio sample plus a written yes/no finding in the task receipt; no automated test (exploratory spike, not product code)
## Command
`node --env-file=apps/worker/.env <spike-script-path>` (path fixed by the owner when written)
## Proof
none
## Done when
the receipt states, with the audio sample as evidence, whether Muse voice is viable for this use case.
## On fail
if the WebSocket protocol can't be driven without a live back-and-forth turn (pure conversational turn-taking, no "speak this exact text" mode), that is itself the finding — report it as non-viable rather than treating it as a task failure needing a retry.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/meta-muse-provider-b-voice, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-meta-muse-provider-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user.
Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Task 2 (the voice spike) is exploratory, not a failing-Command loop: "failure" there is a finding (non-viable), not a bug to re-attempt past the one spike run.
Agent: owner-2026-12-21-meta-muse-provider-t2
