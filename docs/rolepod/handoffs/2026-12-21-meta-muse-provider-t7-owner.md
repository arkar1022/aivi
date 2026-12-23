# Task 7: Project-creation form UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-meta-muse-provider.md · Spec: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/specs/meta-muse-provider-2026-12-21.md
## Worktree
`git worktree add -b meta-muse-provider/a-core .worktrees/meta-muse-provider-a-core` — cd there for every command; the name says which track it holds
## Goal
`"Muse"` appears as a selectable option in the project-creation form's image-provider, voice-provider, and (new) motion-provider controls.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
Task 1
## Read first
`apps/web/src/app/projects/new/NewProjectForm.tsx` (existing `imageProvider`/`ttsEngine` select controls to copy the pattern from)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md):
- `packages/core/src/schemas/project.ts`: `Project.motionProvider` is `z.enum(["auto","muse"]).default("auto")`; `imageProvider` and `ttsEngine` now both accept `"muse"`.
- `packages/db` schema: `Project.motionProvider String @default("auto")`; `SubClipImageSource` enum gained `MUSE_DIRECT` (3rd value, after `SCENE_IMAGE`, `FRESH`).
- Credential provider key for Meta Muse is `"meta_muse"`, seeded from env var `META_MUSE_API_KEY` (single key, no comma-list pool, same pattern as other single-key providers — label `meta_muse-1`).
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/projects/new/NewProjectForm.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-07.md (base checkout only)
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
- "muse"
- ttsEngine
- MuseVoiceProvider*
- everything else (an unowned path: touch it and add an Also touched line; a path another owner holds: a NEEDS line, never an edit)
## Change
- [ ] add `"muse"` as an option in the existing image-provider and voice/TTS-engine selects
- [ ] add a new motion-provider select (`"auto"` / `"muse"`), following the same control pattern
- [ ] if Task 4 found Muse voice non-viable, this task's voice-provider select omits `"muse"` instead
## Test / evidence
Playwright smoke pass at Ship covering the three selects render and submit correctly (per the user's standing instruction to use Playwright, not the Chrome extension, for this feature's browser verification) — not a per-task browser test
## Command
`cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit`
## Proof
none
## Done when
the form type-checks and the three selects are present with correct options.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-07.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/meta-muse-provider-a-core, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-07.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-meta-muse-provider-task7-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-07.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user.
Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Task 2 (the voice spike) is exploratory, not a failing-Command loop: "failure" there is a finding (non-viable), not a bug to re-attempt past the one spike run.
Agent: owner-2026-12-21-meta-muse-provider-t7
