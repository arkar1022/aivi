# Meta Muse Provider Plan

**Goal:** Let a user choose Meta Muse as the image, voice, or motion provider per project, with Muse-motion scenes skipping scene-image generation and Muse's credential health visible on the existing admin page.
**Architecture:** Extend the existing per-project provider-choice fields (`imageProvider`, `ttsEngine`) with a `"muse"` value, add one new field (`motionProvider`) the same way, and add a new `SceneSubClip.imageSource` value (`MUSE_DIRECT`) that the existing job-enqueue route (`scenes/run/route.ts`) already skips correctly with zero changes, since its image-job filters only match `SCENE_IMAGE`/`FRESH`. Three new adapters (`MuseImageProvider`, `MuseVoiceProvider`, `MuseVideoProvider`) implement the existing provider interfaces and share one `ProviderCredential` row.
**Stack:** Meta Model API (`api.meta.ai/v1`, OpenAI-Images-API-compatible for images; video and voice endpoint shapes to be read from the account's own docs at build time), Prisma migration, existing `CredentialScheduler`.

---

## Status
7/7 done · 0 running
- Task 1 — Schema + credential migration: done (`793b75c`)
- Task 2 — Muse Realtime Voice spike: done (`no-commit`)
- Task 3 — Image adapter (MuseImageProvider): done (`f7f9422`)
- Task 4 — Voice adapter (MuseVoiceProvider): done (`c1c427c`)
- Task 5 — Motion adapter (MuseVideoProvider, image-skip capable): done (`1bb3372`)
- Task 6 — Pipeline skip-image branch: done (`2ef420f`)
- Task 7 — Project-creation form UI: done (`2b54377`, fix round `15ebc5e`)

Both tracks' review rounds are closed (Track B: round 2 APPROVED; Track A: round 2 APPROVED — see `## Changes during build` for detail). Track B merged into `director-ai-expansion`. Track A pending merge.

## Source spec
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/specs/meta-muse-provider-2026-12-21.md

## Tasks

### Task 1: Schema + credential migration
- **Delivers:** `Project.motionProvider` field, `SubClipImageSource.MUSE_DIRECT` enum value, `imageProvider`/`ttsEngine` zod schemas accepting `"muse"`, and the Muse key moved from the stray `OPENROUTER_API_KEY` env var into an encrypted `meta_muse` `ProviderCredential` row.
- **Blocked by:** none
- **Track:** A
- [x] **Files:** `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/**`, `packages/core/src/schemas/project.ts`, `apps/web/src/lib/credentialSeed.ts`, `apps/web/src/app/admin/credentials/CredentialsManager.tsx`, `apps/worker/.env`
- **Read first:** `packages/db/prisma/schema.prisma` (`Project`, `SceneSubClip`, `ProviderCredential` models), `apps/web/src/lib/credentialSeed.ts` (`ENV_CREDENTIAL_SOURCES` pattern), `packages/core/src/schemas/project.ts`
- [x] **Change:**
  - [x] add `motionProvider String @default("auto")` to `Project` in `schema.prisma`, migrate
  - [x] add `MUSE_DIRECT` to the `SubClipImageSource` enum in `schema.prisma`, migrate
  - [x] update `packages/core/src/schemas/project.ts`: `ttsEngine: z.enum(["edge", "myanmar_tts", "muse"])`, `imageProvider: z.enum(["auto", "openai", "muse"])`, add `motionProvider: z.enum(["auto", "muse"]).default("auto")`
  - [x] add `{ envVar: "META_MUSE_API_KEY", provider: "meta_muse" }` to `ENV_CREDENTIAL_SOURCES` in `credentialSeed.ts`
  - [x] rename `apps/worker/.env`'s `OPENROUTER_API_KEY` line to `META_MUSE_API_KEY` (same value — it was stored under the wrong name before the platform was identified as Meta's, not OpenRouter)
  - [x] add `["meta_muse", "Meta Muse"]` to the `PROVIDERS` list in `CredentialsManager.tsx` so the admin page shows a readable label
- [x] **Test / evidence:** extend `apps/web/src/app/api/admin/credentials/admin-credentials.test.ts`'s existing seed-from-env pattern with a `meta_muse` case; a `packages/core/src/schemas/project.test.ts`-style parse test asserting `imageProvider: "muse"`, `ttsEngine: "muse"`, `motionProvider: "muse"` all parse
- **Command:** `cd packages/db && pnpm exec prisma migrate dev --name add_meta_muse && cd ../../packages/core && pnpm vitest run src/schemas/project.test.ts && cd ../../apps/web && pnpm vitest run src/app/api/admin/credentials/admin-credentials.test.ts`
- **Owner:** rolepod-builder

- **Done when:** the migration applies cleanly, both zod tests pass, and a `meta_muse` row seeds from `META_MUSE_API_KEY` on worker boot the same way `OPENAI_IMAGE_API_KEYS` seeds `openai` today.
- **On fail:** if the migration conflicts with uncommitted schema changes already in the working tree (the repo has 100+ uncommitted paths per `git status`), stop and ask the user which uncommitted schema changes to keep before migrating — never `prisma migrate reset`.

### Task 2: Muse Realtime Voice spike
- **Delivers:** a written finding — can a fixed Burmese script be submitted to Meta's Muse Realtime Voice WebSocket API and produce usable spoken-Burmese audio at all — gating whether Task 4 builds a real adapter or the voice option gets pulled from the picker.
- **Blocked by:** Task 1 (cross-track edge enters at track B's first task only; the spike itself only needs `META_MUSE_API_KEY`, which Task 1 renames into place)
- **Track:** B
- [x] **Files:** a throwaway script under the worker's scratch area (not committed product code); no product file changes
- **Read first:** the spec's Open questions section (`docs/rolepod/specs/meta-muse-provider-2026-12-21.md`), Meta's own Model API reference pages reachable from the user's logged-in `dev.meta.ai` account (Voice section) for the actual WebSocket/session protocol
- [x] **Change:**
  - [x] open a Muse Realtime Voice session using `META_MUSE_API_KEY` (read directly from env for this spike — it does not need Task 1's credential row)
  - [x] drive it with one fixed Burmese narration script (reuse a real `voiceover` string already generated in this project's story) and capture the resulting audio
  - [x] record: was it text-drivable with no live human turn, and is the resulting Burmese audio intelligible/usable
- [x] **Test / evidence:** manual — a saved audio sample plus a written yes/no finding in the task receipt; no automated test (exploratory spike, not product code)
- **Command:** `node --env-file=apps/worker/.env <spike-script-path>` (path fixed by the owner when written)
- **Owner:** rolepod-builder

- **Done when:** the receipt states, with the audio sample as evidence, whether Muse voice is viable for this use case.
- **On fail:** if the WebSocket protocol can't be driven without a live back-and-forth turn (pure conversational turn-taking, no "speak this exact text" mode), that is itself the finding — report it as non-viable rather than treating it as a task failure needing a retry.

### Task 3: Image adapter (MuseImageProvider)
- **Delivers:** scene/character image generation via Meta's Muse Image model when `project.imageProvider === "muse"`.
- **Blocked by:** Task 1 (needs the `meta_muse` credential row and the `"muse"` schema value)
- **Track:** A
- [x] **Files:** `packages/core/src/providers/metaMuse/MuseImageProvider.ts` (new), `packages/core/src/providers/metaMuse/MuseImageProvider.test.ts` (new), `apps/worker/src/providers/imageProviders.ts`, `packages/core/src/index.ts` (export)
- **Read first:** `packages/core/src/providers/gemini/GeminiImageProvider.ts` (reference-image adapter pattern to copy), `apps/worker/src/providers/imageProviders.ts` (how `project.imageProvider` already selects a provider), `packages/core/src/providers/types.ts:25-37` (`ImageProvider` interface)
- [x] **Change:**
  - [x] implement `MuseImageProvider` against `POST api.meta.ai/v1/images/edits` (confirmed OpenAI-Images-API-compatible, reference images via the `image` argument), matching the `ImageProvider` interface's existing `{ prompt, refs, aspectRatio, size, seed }` request shape
  - [x] wire it into `getImageProviders` in `imageProviders.ts` so `project.imageProvider === "muse"` dispatches to it directly (no fallback ladder — a user choice, per spec Non-goals)
- [x] **Test / evidence:** unit test against a fake HTTP client proving request shape (reference images attached) and response mapping, same seam as `GeminiImageProvider.test.ts`
- **Command:** `cd packages/core && pnpm vitest run src/providers/metaMuse/MuseImageProvider.test.ts && cd ../../apps/worker && pnpm vitest run src/providers/imageProviders.test.ts`
- **Owner:** rolepod-builder

- **Done when:** a project with `imageProvider: "muse"` dispatches `SCENE_IMAGE` jobs to `MuseImageProvider`, proved by the test above.

### Task 4: Voice adapter (MuseVoiceProvider)
- **Delivers:** Burmese narration audio via Muse when `project.ttsEngine === "muse"` — only if Task 2's spike found it viable; otherwise, the `"muse"` option is removed from the voice picker instead.
- **Blocked by:** Task 2
- **Track:** B
- [x] **Files:** `packages/core/src/providers/metaMuse/MuseVoiceProvider.ts` (new, only if spike succeeded), `packages/core/src/providers/metaMuse/MuseVoiceProvider.test.ts` (new), `apps/worker/src/providers/ttsProviders.ts`
- **Read first:** Task 2's receipt (the spike's findings and captured protocol details), `packages/core/src/providers/edge/EdgeTTSProvider.ts` or equivalent existing adapter for the `TTSProvider` interface shape, `packages/core/src/providers/types.ts:63-69`
- [x] **Change:**
  - [x] if Task 2 found Muse voice viable: implement `MuseVoiceProvider` against whatever session protocol the spike confirmed, matching `TTSProvider`'s `{ text, voice, ratePercent, format } -> { audio, durationSec, words }` shape; wire into `getTTSProviders` in `ttsProviders.ts` for `project.ttsEngine === "muse"`
  - [x] if Task 2 found it non-viable: remove `"muse"` from the `ttsEngine` zod enum added in Task 1 and from the form's voice-provider picker (Task 7), and record why under Follow-ups
- [x] **Test / evidence:** unit test against a fake client proving request/response mapping (viable path), or a one-line removal diff (non-viable path)
- **Command:** `cd packages/core && pnpm vitest run src/providers/metaMuse/MuseVoiceProvider.test.ts` (viable path) or `cd packages/core && pnpm vitest run src/schemas/project.test.ts` (non-viable path, confirming `"muse"` no longer parses for `ttsEngine`)
- **Owner:** rolepod-builder

- **Done when:** either a working `MuseVoiceProvider` passes its test, or the option is cleanly removed with no dangling references.

### Task 5: Motion adapter (MuseVideoProvider, image-skip capable)
- **Delivers:** a `VideoProvider`-conforming adapter that can generate a clip either from an existing scene image (normal path) or directly from a prompt + reference images with no image input (Muse-motion path).
- **Blocked by:** Task 1
- **Track:** A
- [x] **Files:** `packages/core/src/providers/metaMuse/MuseVideoProvider.ts` (new), `packages/core/src/providers/metaMuse/MuseVideoProvider.test.ts` (new), `packages/core/src/providers/types.ts` (extend `VideoProvider.generate`'s request), `apps/worker/src/providers/videoProviders.ts`
- **Read first:** `packages/core/src/providers/types.ts:39-61` (`VideoProvider` interface), `packages/core/src/providers/fal/FalVideoProvider.ts` (existing adapter pattern), `apps/worker/src/providers/videoProviders.ts` (`getVideoProviders` dispatch)
- [x] **Change:**
  - [x] extend `VideoProvider.generate`'s request type: `image` becomes optional, add `refs?: { label: string; mime: string; data: Buffer; kind?: "character" | "object" }[]` (mirrors `ImageProvider.generate`'s existing `refs` shape) — every other provider's `generate` keeps requiring `image` in practice since only Muse is ever called without one
  - [x] implement `MuseVideoProvider` against Meta's Muse Video 2 model (`muse-video-2.0`); when `req.image` is present, animate it; when absent, generate directly from `req.prompt` + `req.refs` + `req.durationSec`
  - [x] wire into `getVideoProviders` in `videoProviders.ts` so `project.motionProvider === "muse"` dispatches to it (bypassing the existing fal/replicate/hf_space fallback ladder, a user choice, per spec Non-goals)
- [x] **Test / evidence:** unit test proving both call shapes (with image, without image+refs) against a fake client
- **Command:** `cd packages/core && pnpm vitest run src/providers/metaMuse/MuseVideoProvider.test.ts && cd ../../apps/worker && pnpm vitest run src/providers/videoProviders.test.ts`
- **Owner:** rolepod-builder

- **Done when:** both call shapes are proven, and no existing `VideoProvider` implementation's tests broke from the interface's now-optional `image` field.

### Task 6: Pipeline skip-image branch
- **Delivers:** when `project.motionProvider === "muse"`, sub-clips are created with `imageSource: "MUSE_DIRECT"` (never `SCENE_IMAGE`/`FRESH`), capped at 5s each via the existing sub-clip-splitting mechanism, and `VIDEO_CLIP` jobs for those sub-clips call `MuseVideoProvider` with no image — reusing the scene's `imagePrompt` text and locked character/object reference images instead.
- **Blocked by:** Task 1, Task 5
- **Track:** A
- [x] **Files:** `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/videoClip.ts`, `apps/worker/src/processors/backfillSubClips.test.ts` (Also touched)
- **Read first:** `apps/worker/src/processors/sceneScript.ts:660-690` (sub-clip `imageSource` mapping — the exact point to override for Muse motion, and where the per-sub-clip duration ceiling is enforced against `SCENE_MAX_SEC`), `apps/worker/src/processors/videoClip.ts` (how a sub-clip's selected image asset is currently loaded before calling a `VideoProvider`), `apps/web/src/app/api/projects/[id]/scenes/run/route.ts:133-187` (confirmed: its `imageSource === "SCENE_IMAGE"`/`!== "FRESH"` filters already skip enqueuing any `SCENE_IMAGE` job for a `MUSE_DIRECT` sub-clip with no changes needed to this file)
- [x] **Change:**
  - [x] in `sceneScript.ts`'s sub-clip creation (around line 678), when `project.motionProvider === "muse"`: force `imageSource: "MUSE_DIRECT"` for every sub-clip regardless of what the director LLM output, keep `imagePrompt` populated from the sub-clip's (or scene's) image prompt text as informational input for the video call, leave `imageStatus`/`selectedImageId` null
  - [x] pass a per-provider sub-clip duration ceiling into the prompt/schema build (5s when `motionProvider === "muse"`, existing value otherwise) so the director's planned sub-clip lengths already fit before the existing splitting mechanism runs
  - [x] in `videoClip.ts`, when `subClip.imageSource === "MUSE_DIRECT"`: skip loading a selected image asset, call `MuseVideoProvider.generate` with `image: undefined`, `refs` built from the project's locked character/object reference images (same ref-gathering already used for `SCENE_IMAGE` calls), `prompt: subClip.imagePrompt ?? scene.imagePrompt`, `durationSec: subClip.durationSec`
- [x] **Test / evidence:** extend `backfillSubClips.test.ts`'s existing EDL-total-duration-match pattern with a Muse-motion scene whose sub-clips are all `MUSE_DIRECT` and ≤5s each, asserting (a) total duration matches the scene, (b) zero `Asset` rows of `kind: SCENE_IMAGE`/`SCENE_IMAGE_PROCESSED` exist for that scene
- **Command:** `cd apps/worker && pnpm vitest run src/processors/backfillSubClips.test.ts src/processors/videoClip.test.ts src/processors/sceneScript.ts`
- **Owner:** rolepod-builder

- **Done when:** the extended test passes, proving both the image-skip and the duration-split invariants from the spec's Desired behavior §2-3.

### Task 7: Project-creation form UI
- **Delivers:** `"Muse"` appears as a selectable option in the project-creation form's image-provider, voice-provider, and (new) motion-provider controls.
- **Blocked by:** Task 1
- **Track:** A
- [x] **Files:** `apps/web/src/app/projects/new/NewProjectForm.tsx`
- **Read first:** `apps/web/src/app/projects/new/NewProjectForm.tsx` (existing `imageProvider`/`ttsEngine` select controls to copy the pattern from)
- [x] **Change:**
  - [x] add `"muse"` as an option in the existing image-provider and voice/TTS-engine selects
  - [x] add a new motion-provider select (`"auto"` / `"muse"`), following the same control pattern
  - [x] if Task 4 found Muse voice non-viable, this task's voice-provider select omits `"muse"` instead
- [x] **Test / evidence:** Playwright smoke pass at Ship covering the three selects render and submit correctly (per the user's standing instruction to use Playwright, not the Chrome extension, for this feature's browser verification) — not a per-task browser test
- **Command:** `cd apps/web && pnpm exec tsc -p tsconfig.json --noEmit`
- **Owner:** rolepod-builder

- **Done when:** the form type-checks and the three selects are present with correct options.

## High-risk surfaces touched
- New third-party API credential (`meta_muse`) → Task 1, Task 2, Task 3, Task 4, Task 5, Task 6
- Schema migration (`Project.motionProvider`, `SubClipImageSource.MUSE_DIRECT`) → Task 1, Task 6
- Project-creation form wiring to the new credential-backed providers → Task 7

## Spec coverage (both directions)
- Desired behavior §1 (per-project `"muse"` value for image/voice/motion) → Task 1, Task 3, Task 4, Task 5, Task 7
- Desired behavior §2 (Muse-motion skips scene-image, `MUSE_DIRECT` sub-clip source) → Task 1, Task 6
- Desired behavior §3 (5s Muse sub-clip cap via existing splitting) → Task 6
- Desired behavior §4 (shared `meta_muse` credential, existing health view) → Task 1
- Desired behavior §5 (three new provider adapters) → Task 3, Task 4, Task 5
- Open questions (voice viability spike) → Task 2, Task 4

## Parallel layout
Parallel — contract: `docs/rolepod/plans/2026-12-21-meta-muse-provider-cohesion.md`. Two tracks, disjoint files (Track A never touches voice files; Track B never touches image/motion/schema files beyond reading Task 1's output). Task order lives in each task's Blocked by.

## Tracks
- A — core (schema, image, motion, pipeline, form): Task 1, Task 3, Task 5, Task 6, Task 7 · branch `meta-muse-provider/a-core`
- B — voice (spike + adapter): Task 2, Task 4 · branch `meta-muse-provider/b-voice`

## Ship groups
- **Ship group:** provider-choice — Task 1, Task 3, Task 4, Task 5, Task 7 — seam: the three `Project` provider-choice fields (`imageProvider`, `ttsEngine`, `motionProvider`) and their zod enum
- **Ship group:** image-skip pipeline — Task 1, Task 5, Task 6 — seam: `SubClipImageSource.MUSE_DIRECT` and `VideoProvider.generate`'s now-optional `image`/new `refs`

## Done criteria
Every task done, both tracks merged, the final branch review (`convening-code-review`, R4 — credential + schema high-risk surfaces) closed or ruled, and a project can be created and run end-to-end with `imageProvider`/`ttsEngine`/`motionProvider` all set to `"muse"` (or the voice option correctly absent if Task 2's spike failed).

## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user.
Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Task 2 (the voice spike) is exploratory, not a failing-Command loop: "failure" there is a finding (non-viable), not a bug to re-attempt past the one spike run.

## Risks
- Meta's video/voice endpoint shapes are not confirmed from public docs — Task 3/5's first step is reading the account's own API reference before coding the exact request, which may reveal a different shape than the OpenAI-Images-API-compatible one confirmed for images; if so, the owner adapts the adapter's internals only, the `ImageProvider`/`VideoProvider` interface contract stays the plan's.
- The repo currently has 100+ uncommitted/untracked paths (`git status`); Task 1's migration must be checked against whatever schema state is already uncommitted before running `prisma migrate dev`, per that task's On fail note.

## Changes during build
- Plan base: `844095591d490ce27160fb54ad0c6c4bd8105c85` on branch `director-ai-expansion` (which already carried 117 pre-existing uncommitted files from earlier sessions — untouched by this plan's tasks). `ticket.sh` creates its own track branches (`meta-muse-provider/a-core`, `meta-muse-provider/b-voice`) from this base; an earlier manual `meta-muse-provider` branch was deleted (no commits on it) to avoid a ref-name collision with the track branches.

- Task 1 (`793b75c`): COMPLETED (after Lead reconciliation of stale worktree base) — receipt: docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md gate: no record -> docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-01.md

- Task 2 (`no-commit`): COMPLETED — Muse Realtime Voice is text-drivable, Burmese transcript verbatim-accurate; viable, Task 4 proceeds. No code diff (exploratory spike). Receipt: docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md gate: no record -> docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md

- Task 5 (`1bb3372`): COMPLETED, verified — MuseVideoProvider built with image-skip capability, wired into getVideoProviders. Receipt: docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-05.md gate: no record -> docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-05.md

- Task 4 (`c1c427c`): COMPLETED, verified — real MuseVoiceProvider built (viable path), wired into getTTSProviders. Receipt: docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-04.md gate: no record -> docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-04.md

- Task 6 (`2ef420f`): done gate: no record -> docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-06.md

- Task 3 (`f7f9422`): COMPLETED, verified — MuseImageProvider built against Muse Image's edits endpoint, wired into getImageProviders for imageProvider === "muse". Owner self-flagged the missing dispatch test (same gap Track B was rejected for) and closed it before integration in a follow-up pass to the same owner. Receipt: docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-03.md

- Track B track-end review (spec + standards lenses, `convening-code-review`): round 1 REJECTED — spec lens 1 MAJOR (missing `ttsProviders.test.ts` muse-dispatch assertion) + 1 MINOR (`safety_violation` wrong error code); standards lens 2 MAJOR (unguarded global `WebSocket` under the repo's Node ≥20 floor; duplicated lease/decrypt/release + scheduler-default logic) + 3 MINOR. Reports: `.rolepod/evidence/review/meta-muse-provider-trackB-spec.md`, `.rolepod/evidence/review/meta-muse-provider-trackB-standards.md`. One consolidated fix dispatched to the same owner, landed as `11c4557`. Round 2 (fresh reviewer, delta-only): APPROVED — all 7 findings ADDRESSED, both suites green, no new break. Report: `.rolepod/evidence/review/meta-muse-provider-B-r2.md`. Track B review closed.

- Task 7 (`2b54377`): done gate: no record -> docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-07.md

- Track A track-end review (size-split per task — 5 code tasks, 27 files/2492 lines over the convening-code-review split threshold — one spec + one standards lens per task, 10 reviewers total): Task 1 APPROVED×2 (0 findings). Task 5: spec APPROVED, standards APPROVED-WITH-NITS (1 MAJOR — untested/unenforced prompt-only validation branch in `MuseVideoProvider`; 1 MINOR — misleading HTTP-500 fallback message). Task 6: spec REJECTED (2 MAJOR — Muse `generate()` call dropped `motionPrompt`/camera against spec §2's wording; zero direct test coverage of the new `MUSE_DIRECT` branch in `videoClip.ts`), standards APPROVED-WITH-NITS (1 MAJOR — `gatherLockedRefs()` duplicates `sceneImage.ts`, parked as the already-tracked Follow-up below; 1 MINOR — bare magic number). Task 3: spec APPROVED, standards REJECTED (1 MAJOR — `ctx.signal` never wired into `MuseImageProvider`'s `fetch`, so job cancellation couldn't stop an in-flight request, violating ARCHITECTURE.md §8.2's CANCELLED contract). Task 7: spec APPROVED (1 Follow-up — same `SceneBoard.tsx` gap below), standards REJECTED (1 MAJOR — every `imageSource` binary check in `SceneBoard.tsx` silently mishandled `MUSE_DIRECT`; 1 MINOR — missing voice-option scope note, not acted on). Reports: `.rolepod/evidence/review/meta-muse-provider-A-task{01,03,05,06,07}-{spec,standards}.md`. One consolidated fix dispatched (`15ebc5e`) covering all open MAJORs/MINORs above. While reviewing that fix's own decision brief, the Lead independently caught and fixed one more real blocker the builder had surfaced but left out of scope per its brief: `SceneBoard.tsx`'s "Generate clip" button and its hint were gated on `imageStatus !== "SUCCEEDED"`, which is permanently true for `MUSE_DIRECT` (no image step ever completes) — this would have made Muse-motion clip generation impossible from the UI. Round 2 (fresh reviewer, delta-only, all 7 items including the Lead's own fix): APPROVED, 0 findings, no new break, all suites green. Report: `.rolepod/evidence/review/meta-muse-provider-A-r2.md`. Track A review closed.

- Spec correction: `meta-muse-provider-2026-12-21.md`'s Constraints section said the Muse key was stored under the stray `OPENROUTER_API_KEY` and should be removed once migrated — Task 1's spec-lens reviewer flagged this premise as wrong (`OPENROUTER_API_KEY` is a separate, real, user-provided credential, untouched throughout; the Muse key was under its own `META_MUSE_API_KEY` line from the start of the build). Corrected in the spec file directly.

- Both tracks merged into `director-ai-expansion`: Track B at `afe288d`'s parent merge commit, Track A at `afe288d`. Post-merge: Prisma client regenerated and `ws`/`@types/ws` installed at the workspace root (both were stale/missing on the base checkout, not part of either track's diff). Full suites re-run clean: `packages/core` 325/325, `apps/worker` 100/100, `apps/web` tsc clean, `apps/web` vitest 204/208 (4 failures confined to two pre-existing flaky integration test files that race a live background worker process against shared dev Redis/Postgres — neither file touched by this plan, see Follow-ups).

- Final branch review (`convening-code-review`, both named Ship groups — "provider-choice" and "image-skip pipeline" — plus a sanity check on the Lead's two direct fixes): APPROVED, 0 findings. Report: `.rolepod/evidence/review/meta-muse-provider-final-branch.md`. Plan done criteria met.

## Follow-ups
- Task 2's spike (`docs/rolepod/tasks/2026-12-21-meta-muse-provider/task-02.md`) confirmed Muse Realtime Voice is text-drivable and the server's transcript matched the Burmese input verbatim, but perceptual audio intelligibility was never human-verified (no audio-playback tool in the sandbox) — someone should listen to the saved sample before trusting the voice sector in production. Spec: Open questions (voice viability).
- Meta's own Model API docs show the wrong event shape for Realtime Voice (`item.type: "message"`); the live server actually requires `type: "instruction"` — Task 4 should confirm this against the real API rather than trusting the docs, and flag it to Meta if still wrong.
- Task 6's `videoClip.ts` `gatherLockedRefs()` duplicates `sceneImage.ts`'s locked-character/object ref-gathering logic rather than sharing a helper — `sceneImage.ts` exports none and was outside Task 6's Files. A future refactor should extract one shared helper into `@storyreel/core` if a third caller needs it.
- Task 6: a `MUSE_DIRECT` sub-clip has no Ken Burns fallback when Muse's own provider ladder is exhausted (no source image to pan/zoom) — the job fails outright instead. Acceptable since Muse is an explicit user choice, but worth a product decision on whether a Muse outage needs its own "no video" UX.
- ~~Task 5's untested/unenforced prompt-only validation branch in `MuseVideoProvider` (flagged as a standards nit during Track A review, not acted on at the time)~~ **Resolved 2026-12-21** — a real end-to-end run of a single no-character scene (deliberately no locked characters/objects, per spec's own no-ref case) through the production pipeline hit this directly: `MuseVideoProvider.generate()` threw `BAD_INPUT` for every sub-clip because neither `req.image` nor `req.refs` was present, even though the live API accepts a bare `{model, prompt}` call with no `reference_images` field at all (re-confirmed after the fix: a deliberately invalid `duration` value 400s on `duration`, never on missing references). Removed the guard; `reference_images` is now omitted entirely rather than sent as `[]` when there are no refs, since the image endpoint's own empty-array case is a confirmed 400 and `[]` was never verified for video. `packages/core` (326/326) and `tsc --noEmit` are clean.
- ~~Task 3's `MuseImageProvider` assumes Muse's `/images/edits` request body is JSON with `data:` URI strings for reference images (not multipart/form-data) — same open gap already flagged in `MuseVideoProvider.ts`.~~ **Resolved 2026-12-21** — verified live against the real API (one real billed image call, confirmed with the user first): the real image model id is `muse-image-2.0` (not `muse-image`); reference images must be `images: [{ image_url: "data:<mime>;base64,..." }]` (plural `images`, not the assumed flat `image: [...]` array — the live server rejects that shape outright); a prompt with no refs must call `/images/generations` instead of `/images/edits` with an empty array (which 400s, "length must be >= 1"); `seed` is not an accepted parameter on either endpoint. `MuseImageProvider.ts` and its test were fixed to match and the full `packages/core` suite (327/327) is green.
  - The same spike also covered `MuseVideoProvider.ts`'s equivalent assumption (one real billed video call, confirmed with the user first), and found it was wrong in a bigger way: the real video endpoint is `POST /videos`, an **asynchronous job** (`{id, status: "queued"}`), not a synchronous call — it must be polled at `GET /videos/{id}` until `completed`/`failed`, then the bytes fetched from `GET /videos/{id}/content`. Accepted request fields are only `model`, `prompt`, `duration`, `ratio` (`"16:9"|"9:16"|"1:1"`), and `reference_images: [{ image_url }]` — there is no separate "animate this image" field; an existing still is just one more `reference_images` entry. `size`, `image`, `images`, `steps`, `seed`, and `negative_prompt` are all rejected as unknown parameters. Fixed `MuseVideoProvider.ts` (async create/poll/download, corrected field names, `ctx.signal` now wired into the poll loop so cancellation is real) and its test. This also surfaced a real, separate gap: `VideoProvider.generate()`'s request had no way to tell Muse which aspect ratio to render (every other provider derives it from the input image, which Muse's direct/no-image path doesn't have) — added an optional `aspectRatio` field to the shared `VideoProvider` interface and threaded `IMAGE_ASPECT_RATIO_BY_LAYOUT[project.layout]` through from `videoClip.ts`'s one call site. `packages/core` (327/327), `apps/worker`'s `videoClip.test.ts`/`videoProviders.test.ts` (15/15), and both packages' `tsc --noEmit` are clean.
- `apps/web/src/app/api/projects/route.test.ts` and `.../[id]/export/route.test.ts` fail intermittently/deterministically with `Foreign key constraint violated: JobEvent_jobId_fkey` when run against a live dev environment — confirmed via direct process inspection that a real background worker (`tsx watch src/index.ts`, started by the user's own `pnpm dev`) is polling the same Redis/Postgres the tests use and races their cleanup by writing a JobEvent between the test's own delete steps. Pre-existing, environmental, confirmed unrelated to any file this plan touched (neither file appears in this plan's diff). Worth a test-infra fix (isolate test DB/queue from the dev worker, or stop the dev worker before running this suite) but out of this plan's scope.
