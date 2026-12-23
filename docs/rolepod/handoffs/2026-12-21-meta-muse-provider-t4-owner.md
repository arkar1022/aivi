# Task 4: Voice adapter (MuseVoiceProvider)
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-meta-muse-provider.md · Spec: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/specs/meta-muse-provider-2026-12-21.md
## Worktree
`git worktree add -b meta-muse-provider/b-voice .worktrees/meta-muse-provider-b-voice` — cd there for every command; the name says which track it holds
## Goal
Burmese narration audio via Muse when `project.ttsEngine === "muse"` — only if Task 2's spike found it viable; otherwise, the `"muse"` option is removed from the voice picker instead.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
Task 2
## Read first
Task 2's receipt (the spike's findings and captured protocol details), `packages/core/src/providers/edge/EdgeTTSProvider.ts` or equivalent existing adapter for the `TTSProvider` interface shape, `packages/core/src/providers/types.ts:63-69`
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md):
- Muse Realtime Voice **is text-drivable** with no live human turn: send `conversation.item.create` (`item.type: "instruction"`, `role: "developer"`, content `[{type:"input_text", text:"..."}]`) then `response.create`. The docs' own `type: "message"` example is rejected by the live server — use `type: "instruction"`.
- Burmese audio comes back, and the model's own transcript of it matches the input script verbatim, despite Burmese not being in the docs' listed-supported-languages table.
(cut - the rest is in the receipt)
## Files allowed
- packages/core/src/providers/metaMuse/MuseVoiceProvider.ts
- packages/core/src/providers/metaMuse/MuseVoiceProvider.test.ts
- apps/worker/src/providers/ttsProviders.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-04.md (base checkout only)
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
- [ ] if Task 2 found Muse voice viable: implement `MuseVoiceProvider` against whatever session protocol the spike confirmed, matching `TTSProvider`'s `{ text, voice, ratePercent, format } -> { audio, durationSec, words }` shape; wire into `getTTSProviders` in `ttsProviders.ts` for `project.ttsEngine === "muse"`
- [ ] if Task 2 found it non-viable: remove `"muse"` from the `ttsEngine` zod enum added in Task 1 and from the form's voice-provider picker (Task 7), and record why under Follow-ups
## Test / evidence
unit test against a fake client proving request/response mapping (viable path), or a one-line removal diff (non-viable path)
## Command
`cd packages/core && pnpm vitest run src/providers/metaMuse/MuseVoiceProvider.test.ts` (viable path) or `cd packages/core && pnpm vitest run src/schemas/project.test.ts` (non-viable path, confirming `"muse"` no longer parses for `ttsEngine`)
## Proof
none
## Done when
either a working `MuseVoiceProvider` passes its test, or the option is cleanly removed with no dangling references.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/meta-muse-provider-b-voice, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-04.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-meta-muse-provider-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user.
Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Task 2 (the voice spike) is exploratory, not a failing-Command loop: "failure" there is a finding (non-viable), not a bug to re-attempt past the one spike run.
Agent: owner-2026-12-21-meta-muse-provider-t4
