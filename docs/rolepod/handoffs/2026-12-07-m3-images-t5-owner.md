# Task 5: Character lock endpoint + character generation-board UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m3-images.md · Spec: ARCHITECTURE.md §4.2 (CHARACTER_IMAGES), §4.4 (SCENE_IMAGE), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics — §8.4 not used until M5), §11 (API surface), §15 (M3 scope); AGENT_PROMPTS.md §7 (Gemini image prompt templates + example call). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation and M2 Story complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/characters/:cid/lock { assetId }` sets `Character.lockedAssetId`; `/projects/:id/characters` shows each character's generated takes (thumbnails) with a "Lock this one" action and a "Generate" / "Regenerate" trigger, plus a manual-upload fallback (reusing the existing presign pattern) when a take isn't good enough.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 4 (`Asset` rows / `characters/generate` to generate takes from)
## Read first
`apps/web/src/app/api/projects/[id]/characters/[cid]/route.ts` (Task 6/M2's PATCH pattern — this task's `lock`/`upload` routes are siblings under the same `[cid]/` segment), `apps/web/src/app/projects/[id]/story/StoryReview.tsx` (the editable-card + fetch pattern to copy), ARCHITECTURE.md §5 (`Character.lockedAssetId`, `Asset.version`)
Handoff of Task 4 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-04.md):
For Task 5 (character lock endpoint + generation-board UI) and the track-end review:
- `POST /api/projects/:id/characters/generate` body `{ ids?: string[] }` (all-or-selected) → `202 { jobs: Job[] }`, one `Job{type:"CHARACTER_IMAGE"}` per character, idempotency key `sha256("CHARACTER_IMAGE:${characterId}")` (per-character, not per-project).
- `processCharacterImage(payload: { jobId, projectId, characterId }, { prisma, publisher, s3? })` — `s3` optional, defaults to `createS3Client()`.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/api/projects/[id]/characters/[cid]/lock/route.ts
- lock/route.test.ts
- apps/web/src/app/api/projects/[id]/characters/[cid]/upload/route.ts
- references/route.ts
- apps/web/src/app/projects/[id]/characters/page.tsx
- apps/web/src/app/projects/[id]/characters/CharacterBoard.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-05.md (base checkout only)
## Change
- [ ] `lock/route.ts` POST: `requireProjectOwner`, body `{ assetId: z.string() }`, verify the `Asset` belongs to this character (`prisma.asset.findFirst({ where: { id: assetId, characterId: cid } })`, 404 if not — same "don't trust a foreign id" pattern as M2's nested-resource routes) then `prisma.character.update({ where: { id: cid, projectId }, data: { lockedAssetId: assetId } })`
- [ ] `upload/route.ts` POST: `requireProjectOwner`, same filename-validation `bodySchema` as `references/route.ts` (path-traversal guard), presigns `projects/{id}/characters/{cid}/uploads/{uuid}-{filename}`, creates `Asset({ kind: "CHARACTER_IMAGE", source: "MANUAL_UPLOAD", characterId, storageKey, version: <next> })` eagerly (same "row exists before the object necessarily does" pattern Task 1 used for `ReferenceImage`, since the client supplies `width`/`height` the same way)
- [ ] `CharacterBoard.tsx`: fetches `GET /api/projects/:id` (already returns `characters`; extend this task's read to also need each character's `Asset` rows — the owner adds `assets: { where: { kind: "CHARACTER_IMAGE" } }` to a new, scoped query rather than widening the shared `[id]/route.ts` response, to avoid a cross-task contract change) — renders takes as thumbnails, "Lock" button per take, "Generate"/"Regenerate" button (`POST .../characters/generate`), upload fallback
## Test / evidence
route tests for `lock` (200 + persisted `lockedAssetId`, 404 when `assetId` belongs to a different character, 404 cross-user) and `upload` (200 + presigned URL + `Asset` row, 400 path-traversal filename, 404 cross-user); page follows the established E2E exemption (no dedicated page test, `tsc --noEmit` floor)
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite + typecheck both clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
locking an asset persists `Character.lockedAssetId` and survives a reload; a manually uploaded image becomes a selectable/lockable take alongside generated ones.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-05.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m3-images-task5-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-05.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — this is the one condition that should actually stop the overnight autonomous run, since the Lead has no one to ask yet. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m3-images-t5
