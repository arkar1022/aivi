# Task 4: CHARACTER_IMAGE processor + enqueue route
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m3-images.md · Spec: ARCHITECTURE.md §4.2 (CHARACTER_IMAGES), §4.4 (SCENE_IMAGE), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics — §8.4 not used until M5), §11 (API surface), §15 (M3 scope); AGENT_PROMPTS.md §7 (Gemini image prompt templates + example call). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation and M2 Story complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/characters/generate` (`{ ids?: string[] }`, all-or-selected) enqueues one `CHARACTER_IMAGE` job per character onto the `character-image` queue (already named in `QUEUE_NAMES`, no-op since M1); the processor builds AGENT_PROMPTS §7.1's character-reference-sheet prompt, runs it through `runWithProviders` + `getImageProviders`, uploads the result to S3 (content-addressed key), and persists an `Asset(kind=CHARACTER_IMAGE)` row.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (`ReferenceImage` rows with real bytes), Task 2 (`normalizeToPng`), Task 3 (`getImageProviders`, `GEMINI_ASPECT_RATIO_BY_LAYOUT`)
## Read first
`apps/worker/src/processors/storyPlan.ts` (the exact RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish pattern to repeat), `apps/web/src/lib/s3.ts` (the existing presign-only client, read for `createS3Client()`/`s3Bucket()` reuse), AGENT_PROMPTS.md §7.1 (prompt template, quoted below), ARCHITECTURE.md §8.2 (`inputHash = sha256(provider, model, prompt, refs, params)` idempotency rule)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-01.md):
- `POST /api/projects/:id/references` request body: `{ filename, mime, tag?: "CHARACTER"|"STYLE"|"SETTING"|"OTHER" (default "OTHER"), width: positive int, height: positive int }`.
- Response: `{ url, key, referenceImageId }` (was `{ url, key }` — `referenceImageId` is new).
- A `ReferenceImage` row is now persisted per call; `prisma.referenceImage.findMany({ where: { projectId } })` (used unchanged by `storyPlan.ts`) returns it.
(cut - the rest is in the receipt)
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-02.md):
For Tasks 4 and 6 (both consume these):
- Import from package root `@storyreel/core`: `GEMINI_ASPECT_RATIO_BY_LAYOUT: Record<Layout, "16:9"|"9:16"|"1:1">`, `VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER: Record<Layout, { hfSpace480p: PixelSize; provider720p: PixelSize }>`, `PixelSize = { w: number; h: number }`.
(cut - the rest is in the receipt)
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-03.md):
- `getImageProviders(prisma, deps?): Promise<ImageProvider[]>` from `apps/worker/src/providers/imageProviders.ts`. `deps: { scheduler?, masterKey?, jobType?: "SCENE_IMAGE"|"CHARACTER_IMAGE" (default "SCENE_IMAGE"), createProvider? }` — Task 4/6 should pass `jobType` explicitly per job kind and must not reuse one call's result across both job types (see Concerns).
- `MOCK_PROVIDERS=true` → `[MockImageProvider]`, no DB/Redis/credential touched. Otherwise → one real, scheduler-wrapped `GeminiImageProvider` per enabled `gemini` `ProviderCredential` row, ordered by `priority asc`.
(cut - the rest is in the receipt)
## Files allowed
- apps/worker/src/processors/characterImage.ts
- characterImage.test.ts
- apps/worker/src/index.ts
- apps/worker/src/lib/s3.ts
- apps/web
- src/lib/s3.ts
- apps/web/src/app/api/projects/[id]/characters/generate/route.ts
- apps/web/src/app/api/projects/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-04.md (base checkout only)
## Change
- [ ] `s3.ts` (worker-side): `createS3Client()`/`s3Bucket()` (same shape as `apps/web`'s, duplicated per the established M1 convention — see `apps/web/src/lib/queueClient.ts`'s own doc comment on why cross-app duplication beats a Files-allowed violation), `putObject(key, body, contentType): Promise<void>` (direct `PutObjectCommand`, not presigned — the worker has the bytes already)
- [ ] `characterImage.ts`: payload `{ jobId, projectId, characterId }`; loads `Character` + its `referenceImageIds`-tagged `ReferenceImage` rows (fetch each's bytes from S3 via `GetObjectCommand`); builds the §7.1 prompt (`character.imagePrompt` + style_block from `Project.story.style_block`); computes `inputHash = sha256("gemini-image", model, prompt, refIds.sort().join(","), aspectRatio)`; checks `prisma.asset.findFirst({ where: { characterId, kind: "CHARACTER_IMAGE", inputHash } })` first — a match is reused (§8.2 "no double spend"), skipping generation entirely; else calls `runWithProviders({ jobKind: "image", providers: await getImageProviders(prisma), call: (p) => p.generate(...) })`, normalizes the result to PNG, uploads to `projects/{projectId}/characters/{characterId}/{inputHash}.png`, creates `Asset({ kind: "CHARACTER_IMAGE", characterId, storageKey, inputHash, version: <next version for this character>, costUsd: result.costUsd })`
- [ ] same RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish contract as `storyPlan.ts`/`sceneScript.ts` (duplicated locally, per the plan's own established pattern — three call sites is still not "a one-line import")
- [ ] `characters/generate/route.ts`: `requireProjectOwner`, body `{ ids: z.array(z.string()).optional() }`, resolves to all `Character` rows (or the given ids scoped to this project), for each creates a `Job{type:"CHARACTER_IMAGE"}` + enqueues onto the `character-image` queue (idempotency key `sha256("CHARACTER_IMAGE:${characterId}")` per character, not per project — characters can be regenerated independently)
- [ ] `index.ts`: `character-image` queue's Worker callback now calls `processCharacterImage` (was a no-op since M1)
## Test / evidence
integration test (live Postgres/Redis/MinIO — `docker compose up -d postgres redis minio`) seeding a `Character` + a real `ReferenceImage` (uploaded fixture bytes via `putObject` directly in the test setup), running the processor with `MOCK_PROVIDERS=true`, asserting an `Asset(kind=CHARACTER_IMAGE)` row with a real `storageKey` whose S3 object exists (one `GetObjectCommand` round-trip in the assertion) and a non-empty `inputHash`; a second run with the same inputs asserts no new `Asset` row is created (dedupe) and no second provider call happens (count via a provider-call spy)
## Command
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Proof
worker + web suites green
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Done when
enqueuing `characters/generate` for a project with locked reference images ends with one `Asset(kind=CHARACTER_IMAGE)` row per character, each with a real, fetchable S3 object; re-running the same job produces no duplicate `Asset` and no duplicate provider call.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m3-images-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — this is the one condition that should actually stop the overnight autonomous run, since the Lead has no one to ask yet. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m3-images-t4
