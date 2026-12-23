# Task 6: Pipeline skip-image branch
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-meta-muse-provider.md · Spec: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/specs/meta-muse-provider-2026-12-21.md
## Worktree
`git worktree add -b meta-muse-provider/a-core .worktrees/meta-muse-provider-a-core` — cd there for every command; the name says which track it holds
## Goal
when `project.motionProvider === "muse"`, sub-clips are created with `imageSource: "MUSE_DIRECT"` (never `SCENE_IMAGE`/`FRESH`), capped at 5s each via the existing sub-clip-splitting mechanism, and `VIDEO_CLIP` jobs for those sub-clips call `MuseVideoProvider` with no image — reusing the scene's `imagePrompt` text and locked character/object reference images instead.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
Task 1, Task 5
## Read first
`apps/worker/src/processors/sceneScript.ts:660-690` (sub-clip `imageSource` mapping — the exact point to override for Muse motion, and where the per-sub-clip duration ceiling is enforced against `SCENE_MAX_SEC`), `apps/worker/src/processors/videoClip.ts` (how a sub-clip's selected image asset is currently loaded before calling a `VideoProvider`), `apps/web/src/app/api/projects/[id]/scenes/run/route.ts:133-187` (confirmed: its `imageSource === "SCENE_IMAGE"`/`!== "FRESH"` filters already skip enqueuing any `SCENE_IMAGE` job for a `MUSE_DIRECT` sub-clip with no changes needed to this file)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md):
- `packages/core/src/schemas/project.ts`: `Project.motionProvider` is `z.enum(["auto","muse"]).default("auto")`; `imageProvider` and `ttsEngine` now both accept `"muse"`.
- `packages/db` schema: `Project.motionProvider String @default("auto")`; `SubClipImageSource` enum gained `MUSE_DIRECT` (3rd value, after `SCENE_IMAGE`, `FRESH`).
- Credential provider key for Meta Muse is `"meta_muse"`, seeded from env var `META_MUSE_API_KEY` (single key, no comma-list pool, same pattern as other single-key providers — label `meta_muse-1`).
(cut - the rest is in the receipt)
Handoff of Task 5 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-05.md):
- `VideoProvider.generate`'s `req.image` is now optional; `req.refs?: { label; mime; data; kind? }[]` mirrors `ImageProvider.generate`'s refs shape, used only when `image` is absent.
- `getVideoProviders(prisma, deps)` gained `deps.motionProvider?: "auto" | "muse"` (default `"auto"`, byte-identical to before) and `deps.createMuseProvider` test seam. Pass `motionProvider: project.motionProvider` to dispatch only to `meta_muse` credentials, bypassing fal/replicate/hf_space.
- `MuseVideoProvider.id === "meta_muse"`; wrapped credential ids are `` `meta_muse:${row.id}` ``.
(cut - the rest is in the receipt)
## Files allowed
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/videoClip.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-06.md (base checkout only)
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
- apps/web/src/app/projects/new/NewProjectForm.tsx
- "muse"
- ttsEngine
- MuseVoiceProvider*
- everything else (an unowned path: touch it and add an Also touched line; a path another owner holds: a NEEDS line, never an edit)
## Change
- [ ] in `sceneScript.ts`'s sub-clip creation (around line 678), when `project.motionProvider === "muse"`: force `imageSource: "MUSE_DIRECT"` for every sub-clip regardless of what the director LLM output, keep `imagePrompt` populated from the sub-clip's (or scene's) image prompt text as informational input for the video call, leave `imageStatus`/`selectedImageId` null
- [ ] pass a per-provider sub-clip duration ceiling into the prompt/schema build (5s when `motionProvider === "muse"`, existing value otherwise) so the director's planned sub-clip lengths already fit before the existing splitting mechanism runs
- [ ] in `videoClip.ts`, when `subClip.imageSource === "MUSE_DIRECT"`: skip loading a selected image asset, call `MuseVideoProvider.generate` with `image: undefined`, `refs` built from the project's locked character/object reference images (same ref-gathering already used for `SCENE_IMAGE` calls), `prompt: subClip.imagePrompt ?? scene.imagePrompt`, `durationSec: subClip.durationSec`
## Test / evidence
extend `backfillSubClips.test.ts`'s existing EDL-total-duration-match pattern with a Muse-motion scene whose sub-clips are all `MUSE_DIRECT` and ≤5s each, asserting (a) total duration matches the scene, (b) zero `Asset` rows of `kind: SCENE_IMAGE`/`SCENE_IMAGE_PROCESSED` exist for that scene
## Command
`cd apps/worker && pnpm vitest run src/processors/backfillSubClips.test.ts src/processors/videoClip.test.ts src/processors/sceneScript.ts`
## Proof
none
## Done when
the extended test passes, proving both the image-skip and the duration-split invariants from the spec's Desired behavior §2-3.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-06.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/meta-muse-provider-a-core, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-06.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-meta-muse-provider-task6-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-06.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user.
Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Task 2 (the voice spike) is exploratory, not a failing-Command loop: "failure" there is a finding (non-viable), not a bug to re-attempt past the one spike run.
Agent: owner-2026-12-21-meta-muse-provider-t6
