# Plan: Adapt a Story — Phase 2 (background-music sourcing)

Spec: `docs/rolepod/specs/adapt-a-story-music-2026-12-21.md`
Map: `docs/rolepod/maps/adapt-a-story-2026-12-21.md` (phase 2 of 3)
Route: R4 (DB migration: new `JobType` enum value) → Plan → write-plan · Owner: Lead

Decided since the spec was approved: the search source is the archive.org-style no-key search (`advancedsearch.php`, CC0/CC-BY/CC-BY-SA only) — confirmed with the user; the spec's Open question is closed.

## Status
4/4 done · COMPLETE, final review APPROVED, merged to `adapt-a-story` at `7e3982c`
- Task 1 — `MUSIC_CUE` job type + director-LLM cue generation: done (`a30755b`)
- Task 2 — archive.org search/download module: done (`86dec86`)
- Task 3 — wire cues → search → `MUSIC` asset + `EdlMusicClip`, graceful no-match: done (`7d385e6`)
- Task 4 — API route to trigger `MUSIC_CUE`: done (`11cb4c9`)

## Tracks

One track, sequential (small phase, one coherent processor + its supporting module): Task 1 → Task 2 → Task 3 → Task 4.

### Task 1: `MUSIC_CUE` job type + director-LLM cue generation

- **Delivers:** `JobType.MUSIC_CUE` enum value + additive migration; new `apps/worker/src/processors/musicCue.ts` with a system prompt (modeled on `storyPlan.ts`'s `buildSystemPrompt`/`callWithRepair` pattern) that takes the project's finalized scene list + mood/genre/tone and returns one or more music cues: `{ mood_genre: string, placement: "whole_piece" | { start_sec: number, end_sec: number }, loudness_intent: "background" | "prominent" }[]`, via the existing `FallbackLLMProvider`. No search/download yet — this task stops at validated cue output.
- **Blocked by:** none
- **Track:** single track, first task
- **Files:** `packages/db/prisma/schema.prisma` (add `MUSIC_CUE` to `enum JobType`), new migration under `packages/db/prisma/migrations/`, new `apps/worker/src/processors/musicCue.ts`, new `apps/worker/src/processors/musicCue.test.ts`
- **Read first:** `apps/worker/src/processors/storyPlan.ts` (full — the `buildSystemPrompt`/`storyPlanJsonSchema`/`callWithRepair`/`processStoryPlan` pattern to copy), `packages/db/prisma/schema.prisma` lines 85-96 (`JobType` enum)
- **Change:** add the enum value and migration; write `musicCuePayloadSchema` (`{ jobId, projectId }`, same shape as `storyPlanPayloadSchema`); write the cue JSON schema + zod type; write `buildSystemPrompt()` instructing mood/genre + placement + loudness only, explicitly never a specific track/artist/URL (per the spec's Non-goals); `processMusicCue()` loads the project + its `Scene[]`, calls the LLM via `callWithRepair`, and returns the validated cue list (persisted nowhere yet — Task 3 consumes the return value directly within the same job run, since the search/download step is this same processor's continuation per the spec's Chosen approach, not a second job type).
- **Test / evidence:** unit test with a `MockLLMProvider` fixture asserting the returned cues match the schema and that the system prompt text never asks for a specific track name/URL.
- **Proof:** the new test passing, plus `musicCue.test.ts`'s cue-schema validation case.
- **Command:** `cd packages/db && npx prisma migrate dev --name music_cue_job_type && cd ../../apps/worker && pnpm vitest run src/processors/musicCue.test.ts`
- **Owner:** rolepod-builder, `domain: architecture` (migration)
- **Done when:** migration applies cleanly, test passes, `tsc --noEmit` clean for `apps/worker`.
- **On fail:** compare the cue JSON schema against `storyPlanJsonSchema`'s own `additionalProperties: false` pattern — a missing `required` entry is the usual `callWithRepair` failure mode.

### Task 2: archive.org search/download module

- **Delivers:** new `packages/core/src/media/musicSearch.ts`: given a mood/genre text query, calls archive.org's `advancedsearch.php` (same method used by hand this session), filters results to CC0/CC-BY/CC-BY-SA licenses only (excluding `by-nc`/`nd`, same exclusion used by hand), returns the best match's metadata (`title`, `artist`/`creator`, `identifier`, `license` URL) or `null` when nothing qualifies; a paired `downloadTrack()` that fetches the matched file's bytes given its archive.org identifier.
- **Blocked by:** none (no file overlap with Task 1; both block only Task 3)
- **Track:** single track — runs after Task 1 in this plan's build order, but has no code dependency on it
- **Files:** new `packages/core/src/media/musicSearch.ts`, new `packages/core/src/media/musicSearch.test.ts`
- **Read first:** none in-repo (this is new, standalone logic) — the archive.org query shape already proven by hand this session: `https://archive.org/advancedsearch.php?q=<mood query> AND licenseurl:(*creativecommons*)&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=licenseurl&output=json`
- **Change:** implement `searchTrack(query: string): Promise<{ identifier, title, artist, licenseUrl } | null>` and `downloadTrack(identifier: string): Promise<Buffer>`; the license filter rejects any `licenseurl` containing `by-nc` or `/nd` (matching this session's manual exclusion); `searchTrack` returns `null` on zero qualifying results or any network error (never throws) so Task 3 can degrade gracefully.
- **Test / evidence:** unit tests with a mocked `fetch`: a qualifying CC-BY result returns its metadata; a `by-nc`-only result set returns `null`; a network error returns `null`, not a thrown exception.
- **Proof:** the three test cases above passing.
- **Command:** `cd packages/core && pnpm vitest run src/media/musicSearch.test.ts`
- **Owner:** rolepod-builder
- **Done when:** all three cases pass, `tsc --noEmit` clean for `packages/core`.
- **On fail:** verify against a real archive.org query by hand first (`curl` the same URL) — the field names in the JSON response (`identifier`, `licenseurl`) are the usual source of a silent empty-result bug.

### Task 3: wire cues → search → `MUSIC` asset + `EdlMusicClip`, graceful no-match

- **Delivers:** `musicCue.ts`'s `processMusicCue()` extended: for each validated cue, calls `musicSearch.searchTrack(cue.mood_genre)`; on a match, `downloadTrack()`s it, uploads it to storage, creates an `Asset(kind: "MUSIC", source: "GENERATED")` row with `params` recording `{ title, artist, source: "archive.org", license }`, and pushes a corresponding `EdlMusicClip` (reusing `edlMusicClipSchema` unchanged) onto `Project.edl` at the cue's placement; on no match or a download failure, logs a warning and skips that cue's clip — the job still succeeds as long as at least the cue-generation step succeeded (a project may end up with partial or no music, never a failed job).
- **Blocked by:** Task 1 (consumes its cue output), Task 2 (consumes `searchTrack`/`downloadTrack`)
- **Track:** single track
- **Files:** `apps/worker/src/processors/musicCue.ts`, `apps/worker/src/processors/musicCue.test.ts`, `apps/worker/src/index.ts`
- **Read first:** `packages/core/src/schemas/edl.ts` lines 56-65 (`edlMusicClipSchema`), the `Asset` model in `packages/db/prisma/schema.prisma` lines 282-303, an existing asset-creation processor's storage-upload call (e.g. `apps/worker/src/processors/sceneImage.ts`'s upload-to-MinIO pattern) for the exact client/call to copy, `apps/worker/src/index.ts`'s existing `job.data.type` switch (the `"STORY_PLAN"` branch around line 202) for the RUNNING/SUCCEEDED/FAILED JobEvent + status-update pattern every other job type follows
- **Change:** extend `processMusicCue()` per Delivers above; `EdlMusicClip.id` generated via `randomUUID()` matching every other EDL-entity-id pattern in this codebase. Also wire `JobType.MUSIC_CUE` into `apps/worker/src/index.ts`'s dispatcher switch (Task 1 built `processMusicCue()` as a plain function with no queue wiring yet — this was missed in the original task split and is added here since Task 4's route needs a real dispatcher branch to enqueue against).
- **Test / evidence:** `musicCue.test.ts` cases: (1) a successful cue → search → download path ends with one `Asset` row and one `EdlMusicClip` pushed, `Asset.params` carrying title/artist/source/license; (2) a cue whose search returns `null` → the job still succeeds with `tracks.music` simply missing that cue's clip (per the spec's Success criteria).
- **Proof:** the two cases above, passing.
- **Command:** `cd apps/worker && pnpm vitest run src/processors/musicCue.test.ts`
- **Owner:** rolepod-builder
- **Done when:** both cases pass; the full `musicCue.test.ts` suite (Task 1 + Task 3's cases) green; `tsc --noEmit` clean.
- **On fail:** check the no-match path is a `try`/`catch` around the search+download+upload block per cue, not around the whole job — a thrown error inside one cue's handling must never abort the other cues or fail the job.

### Task 4: API route to trigger `MUSIC_CUE`

- **Delivers:** `POST /api/projects/:id/music/generate` enqueues a `Job{type: "MUSIC_CUE"}` for the project, modeled directly on the existing `POST /api/projects/:id/characters/generate` route's auth/ownership/idempotency-key pattern.
- **Blocked by:** Task 3 (the job must do real work before exposing a route to trigger it)
- **Track:** single track, last task
- **Files:** new `apps/web/src/app/api/projects/[id]/music/generate/route.ts`, new `apps/web/src/app/api/projects/[id]/music/generate/route.test.ts`
- **Read first:** `apps/web/src/app/api/projects/[id]/characters/generate/route.ts` (full — the auth/ownership-check/idempotency-key/enqueue pattern to copy)
- **Change:** copy the characters/generate route's shape: session auth, project-ownership check, an idempotency key scoped `MUSIC_CUE:${projectId}`, enqueue onto the `story` queue (same queue `STORY_PLAN`/`SCENE_SCRIPT` use, per the worker dispatcher's existing `job.data.type` switch).
- **Test / evidence:** route test: an authenticated owner's POST enqueues exactly one `MUSIC_CUE` job; a non-owner's POST gets 403/404 (matching the characters/generate route's own existing ownership-check test).
- **Proof:** the two cases above, passing.
- **Command:** `cd apps/web && pnpm vitest run src/app/api/projects/[id]/music/generate/route.test.ts`
- **Owner:** rolepod-builder
- **Done when:** both cases pass, `tsc --noEmit` clean for `apps/web`.
- **On fail:** check the worker dispatcher's `job.data.type` switch in `apps/worker/src/index.ts` actually routes `"MUSIC_CUE"` to `processMusicCue` — a route that enqueues correctly but a dispatcher that doesn't recognize the type fails silently in the worker logs, not the route test.

## High-risk surfaces touched

- DB migration (schema change) → Task 1 — additive only (one new enum value, no column/table change, no data deletion).

No auth, billing, credential, or deletion path in any task (Task 4's auth/ownership check reuses the existing pattern unchanged, not a new surface).

## Parallel layout

Sequential — single owner.

## Failure policy

A task's Command fails → fix within this task before starting the next (strict sequential order; no parallel tracks in this phase).

## Changes during build

(plan base recorded at Task 1 dispatch)

- Task 1 (`a30755b`): COMPLETED, verified: 3/3 tests pass, migration clean gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-01.md

- Task 2 (`86dec86`): COMPLETED, verified: 5/5 tests pass; downloadTrack throws on failure, Task 3 must catch it gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-02.md

- Task 3 (`7d385e6`): COMPLETED, verified: 5/5 tests pass; dispatcher wiring fix folded in gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-03.md

- Task 4 (`11cb4c9`): Task 4 COMPLETED/VERIFIED: music/generate route, 2/2 tests + tsc clean. Follow-up: no budget-cap/concurrency gate on this route (brief didn't ask for one). gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-music/task-04.md

- Final branch review round 1: spec lens REJECTED (1 MAJOR: `isQualifyingLicense` in `musicSearch.ts` failed open on any unrecognized license-URL shape, including CC0's own shape, which only passed by accident — undermines the spec's licensing-correctness requirement); standards lens APPROVED-WITH-NITS (0 blocker/major, 2 minor: `musicCue.ts` drops `errorCode` on FAILED unlike `storyPlan.ts`'s convention; an unused `projectId`/`llm` destructure). Reports: `.rolepod/evidence/review/2026-12-21-adapt-a-story-music-final-{spec,standards}.md`.
- Fix (`7e3982c`): `isQualifyingLicense` rewritten as an explicit CC0/CC-BY/CC-BY-SA allowlist, fails closed on everything else; added CC0 + malformed-shape regression tests (8/8 passing, tsc clean). Receipt: `.rolepod/evidence/review/2026-12-21-adapt-a-story-music-final-fix1.md`.
- Final branch review round 2 (delta only): spec lens APPROVED — MAJOR and CC0-coverage MINOR both ADDRESSED, no new break. Report: `.rolepod/evidence/review/2026-12-21-adapt-a-story-music-final-spec-r2.md`. Plan CLOSED at `7e3982c` on branch `adapt-a-story`.

## Follow-ups

- A Pixabay API key as a richer/better-curated alternate or additional search source, per the spec's Rejected approaches — not needed for this phase, tracked for later if archive.org's catalog proves too thin in practice.
- `loadOrInitEdl`'s minimal-default-EDL fallback (used when a project has no `Project.edl` yet) can race with a future EDL-assembly step, since both would call `prisma.project.update({ data: { edl } })` on the same column with no merge/lock — not exercised today since no EDL-assembly step exists yet; revisit once one does.
- `Asset.mime` for a `MUSIC` asset is hardcoded `"audio/mpeg"` regardless of the downloaded track's actual format (mp3/flac/wav) — `downloadTrack()`'s return type carries no format metadata. A flac/wav match would be mislabeled; fix by having `musicSearch.ts`'s `downloadTrack` return the real content-type alongside the bytes.
- No dedupe/versioning across repeated `MUSIC_CUE` runs for the same project — `Project.edl.tracks.music` accumulates clips rather than replacing prior ones on a re-run.
- No budget-cap/concurrency gate on `POST /api/projects/:id/music/generate`, unlike the equivalent gates on `characters/generate` — not required by this plan's Task 4 brief; revisit if music generation needs the same cost/concurrency protection.
- `musicCue.ts`'s FAILED path drops `errorCode` (sibling `storyPlan.ts` sets it; the UI elsewhere surfaces `Job.errorCode`) — cosmetic, dismissed for this phase, worth a one-line fix next time this file is touched.
- The `{start_sec, end_sec}` placement-window branch in `processMusicCue` is untested at the worker-persistence layer (covered only at the schema level) — not required by the spec's Success criteria.
