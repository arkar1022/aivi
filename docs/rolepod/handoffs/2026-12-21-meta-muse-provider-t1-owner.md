# Task 1: Schema + credential migration
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-meta-muse-provider.md · Spec: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/specs/meta-muse-provider-2026-12-21.md
## Worktree
`git worktree add -b meta-muse-provider/a-core .worktrees/meta-muse-provider-a-core` — cd there for every command; the name says which track it holds
## Goal
`Project.motionProvider` field, `SubClipImageSource.MUSE_DIRECT` enum value, `imageProvider`/`ttsEngine` zod schemas accepting `"muse"`, and the Muse key moved from the stray `OPENROUTER_API_KEY` env var into an encrypted `meta_muse` `ProviderCredential` row.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/db/prisma/schema.prisma` (`Project`, `SceneSubClip`, `ProviderCredential` models), `apps/web/src/lib/credentialSeed.ts` (`ENV_CREDENTIAL_SOURCES` pattern), `packages/core/src/schemas/project.ts`
## Files allowed
- packages/db/prisma/schema.prisma
- packages/db/prisma/migrations/**
- packages/core/src/schemas/project.ts
- apps/web/src/lib/credentialSeed.ts
- apps/web/src/app/admin/credentials/CredentialsManager.tsx
- apps/worker/.env
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md (base checkout only)
## Files forbidden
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
- [ ] add `motionProvider String @default("auto")` to `Project` in `schema.prisma`, migrate
- [ ] add `MUSE_DIRECT` to the `SubClipImageSource` enum in `schema.prisma`, migrate
- [ ] update `packages/core/src/schemas/project.ts`: `ttsEngine: z.enum(["edge", "myanmar_tts", "muse"])`, `imageProvider: z.enum(["auto", "openai", "muse"])`, add `motionProvider: z.enum(["auto", "muse"]).default("auto")`
- [ ] add `{ envVar: "META_MUSE_API_KEY", provider: "meta_muse" }` to `ENV_CREDENTIAL_SOURCES` in `credentialSeed.ts`
- [ ] rename `apps/worker/.env`'s `OPENROUTER_API_KEY` line to `META_MUSE_API_KEY` (same value — it was stored under the wrong name before the platform was identified as Meta's, not OpenRouter)
- [ ] add `["meta_muse", "Meta Muse"]` to the `PROVIDERS` list in `CredentialsManager.tsx` so the admin page shows a readable label
## Test / evidence
extend `apps/web/src/app/api/admin/credentials/admin-credentials.test.ts`'s existing seed-from-env pattern with a `meta_muse` case; a `packages/core/src/schemas/project.test.ts`-style parse test asserting `imageProvider: "muse"`, `ttsEngine: "muse"`, `motionProvider: "muse"` all parse
## Command
`cd packages/db && pnpm exec prisma migrate dev --name add_meta_muse && cd ../../packages/core && pnpm vitest run src/schemas/project.test.ts && cd ../../apps/web && pnpm vitest run src/app/api/admin/credentials/admin-credentials.test.ts`
## Proof
none
## Done when
the migration applies cleanly, both zod tests pass, and a `meta_muse` row seeds from `META_MUSE_API_KEY` on worker boot the same way `OPENAI_IMAGE_API_KEYS` seeds `openai` today.
## On fail
if the migration conflicts with uncommitted schema changes already in the working tree (the repo has 100+ uncommitted paths per `git status`), stop and ask the user which uncommitted schema changes to keep before migrating — never `prisma migrate reset`.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/meta-muse-provider-a-core, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-meta-muse-provider-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user.
Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Task 2 (the voice spike) is exploratory, not a failing-Command loop: "failure" there is a finding (non-viable), not a bug to re-attempt past the one spike run.
Agent: owner-2026-12-21-meta-muse-provider-t1
