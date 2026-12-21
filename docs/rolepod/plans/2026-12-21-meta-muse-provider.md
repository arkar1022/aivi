# Meta Muse Provider Plan

**Goal:** Let a user choose Meta Muse as the image, voice, or motion provider per project, with Muse-motion scenes skipping scene-image generation and Muse's credential health visible on the existing admin page.
**Architecture:** Extend the existing per-project provider-choice fields (`imageProvider`, `ttsEngine`) with a `"muse"` value, add one new field (`motionProvider`) the same way, and add a new `SceneSubClip.imageSource` value (`MUSE_DIRECT`) that the existing job-enqueue route (`scenes/run/route.ts`) already skips correctly with zero changes, since its image-job filters only match `SCENE_IMAGE`/`FRESH`. Three new adapters (`MuseImageProvider`, `MuseVoiceProvider`, `MuseVideoProvider`) implement the existing provider interfaces and share one `ProviderCredential` row.
**Stack:** Meta Model API (`api.meta.ai/v1`, OpenAI-Images-API-compatible for images; video and voice endpoint shapes to be read from the account's own docs at build time), Prisma migration, existing `CredentialScheduler`.

---

## Status
0/7 done · 1 running
- Task 1 — Schema + credential migration: running (rolepod-builder, since 13:14)
- Task 2 — Muse Realtime Voice spike: waits on 1
- Task 3 — Image adapter (MuseImageProvider): waits on 1
- Task 4 — Voice adapter (MuseVoiceProvider): waits on 2
- Task 5 — Motion adapter (MuseVideoProvider, image-skip capable): waits on 1
- Task 6 — Pipeline skip-image branch: waits on 1, 5
- Task 7 — Project-creation form UI: waits on 1

## Source spec
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/specs/meta-muse-provider-2026-12-21.md

## Tasks

### Task 1: Schema + credential migration
- **Delivers:** `Project.motionProvider` field, `SubClipImageSource.MUSE_DIRECT` enum value, `imageProvider`/`ttsEngine` zod schemas accepting `"muse"`, and the Muse key moved from the stray `OPENROUTER_API_KEY` env var into an encrypted `meta_muse` `ProviderCredential` row.
- **Blocked by:** none
- **Track:** A
- [ ] **Files:** `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/**`, `packages/core/src/schemas/project.ts`, `apps/web/src/lib/credentialSeed.ts`, `apps/web/src/app/admin/credentials/CredentialsManager.tsx`, `apps/worker/.env`
- **Read first:** `packages/db/prisma/schema.prisma` (`Project`, `SceneSubClip`, `ProviderCredential` models), `apps/web/src/lib/credentialSeed.ts` (`ENV_CREDENTIAL_SOURCES` pattern), `packages/core/src/schemas/project.ts`
- [ ] **Change:**
  - [ ] add `motionProvider String @default("auto")` to `Project` in `schema.prisma`, migrate
  - [ ] add `MUSE_DIRECT` to the `SubClipImageSource` enum in `schema.prisma`, migrate
  - [ ] update `packages/core/src/schemas/project.ts`: `ttsEngine: z.enum(["edge", "myanmar_tts", "muse"])`, `imageProvider: z.enum(["auto", "openai", "muse"])`, add `motionProvider: z.enum(["auto", "muse"]).default("auto")`
  - [ ] add `{ envVar: "META_MUSE_API_KEY", provider: "meta_muse" }` to `ENV_CREDENTIAL_SOURCES` in `credentialSeed.ts`
  - [ ] rename `apps/worker/.env`'s `OPENROUTER_API_KEY` line to `META_MUSE_API_KEY` (same value — it was stored under the wrong name before the platform was identified as Meta's, not OpenRouter)
  - [ ] add `["meta_muse", "Meta Muse"]` to the `PROVIDERS` list in `CredentialsManager.tsx` so the admin page shows a readable label
- [ ] **Test / evidence:** extend `apps/web/src/app/api/admin/credentials/admin-credentials.test.ts`'s existing seed-from-env pattern with a `meta_muse` case; a `packages/core/src/schemas/project.test.ts`-style parse test asserting `imageProvider: "muse"`, `ttsEngine: "muse"`, `motionProvider: "muse"` all parse
- **Command:** `cd packages/db && pnpm exec prisma migrate dev --name add_meta_muse && cd ../../packages/core && pnpm vitest run src/schemas/project.test.ts && cd ../../apps/web && pnpm vitest run src/app/api/admin/credentials/admin-credentials.test.ts`
- **Owner:** rolepod-builder

- **Done when:** the migration applies cleanly, both zod tests pass, and a `meta_muse` row seeds from `META_MUSE_API_KEY` on worker boot the same way `OPENAI_IMAGE_API_KEYS` seeds `openai` today.
- **On fail:** if the migration conflicts with uncommitted schema changes already in the working tree (the repo has 100+ uncommitted paths per `git status`), stop and ask the user which uncommitted schema changes to keep before migrating — never `prisma migrate reset`.

### Task 2: Muse Realtime Voice spike
- **Delivers:** a written finding — can a fixed Burmese script be submitted to Meta's Muse Realtime Voice WebSocket API and produce usable spoken-Burmese audio at all — gating whether Task 4 builds a real adapter or the voice option gets pulled from the picker.
- **Blocked by:** Task 1 (cross-track edge enters at track B's first task only; the spike itself only needs `META_MUSE_API_KEY`, which Task 1 renames into place)
- **Track:** B
- [ ] **Files:** a throwaway script under the worker's scratch area (not committed product code); no product file changes
- **Read first:** the spec's Open questions section (`docs/rolepod/specs/meta-muse-provider-2026-12-21.md`), Meta's own Model API reference pages reachable from the user's logged-in `dev.meta.ai` account (Voice section) for the actual WebSocket/session protocol
- [ ] **Change:**
  - [ ] open a Muse Realtime Voice session using `META_MUSE_API_KEY` (read directly from env for this spike — it does not need Task 1's credential row)
  - [ ] drive it with one fixed Burmese narration script (reuse a real `voiceover` string already generated in this project's story) and capture the resulting audio
  - [ ] record: was it text-drivable with no live human turn, and is the resulting Burmese audio intelligible/usable
- [ ] **Test / evidence:** manual — a saved audio sample plus a written yes/no finding in the task receipt; no automated test (exploratory spike, not product code)
- **Command:** `node --env-file=apps/worker/.env <spike-script-path>` (path fixed by the owner when written)
- **Owner:** rolepod-builder

- **Done when:** the receipt states, with the audio sample as evidence, whether Muse voice is viable for this use case.
- **On fail:** if the WebSocket protocol can't be driven without a live back-and-forth turn (pure conversational turn-taking, no "speak this exact text" mode), that is itself the finding — report it as non-viable rather than treating it as a task failure needing a retry.

### Task 3: Image adapter (MuseImageProvider)
- **Delivers:** scene/character image generation via Meta's Muse Image model when `project.imageProvider === "muse"`.
- **Blocked by:** Task 1 (needs the `meta_muse` credential row and the `"muse"` schema value)
- **Track:** A
- [ ] **Files:** `packages/core/src/providers/metaMuse/MuseImageProvider.ts` (new), `packages/core/src/providers/metaMuse/MuseImageProvider.test.ts` (new), `apps/worker/src/providers/imageProviders.ts`, `packages/core/src/index.ts` (export)
- **Read first:** `packages/core/src/providers/gemini/GeminiImageProvider.ts` (reference-image adapter pattern to copy), `apps/worker/src/providers/imageProviders.ts` (how `project.imageProvider` already selects a provider), `packages/core/src/providers/types.ts:25-37` (`ImageProvider` interface)
- [ ] **Change:**
  - [ ] implement `MuseImageProvider` against `POST api.meta.ai/v1/images/edits` (confirmed OpenAI-Images-API-compatible, reference images via the `image` argument), matching the `ImageProvider` interface's existing `{ prompt, refs, aspectRatio, size, seed }` request shape
  - [ ] wire it into `getImageProviders` in `imageProviders.ts` so `project.imageProvider === "muse"` dispatches to it directly (no fallback ladder — a user choice, per spec Non-goals)
- [ ] **Test / evidence:** unit test against a fake HTTP client proving request shape (reference images attached) and response mapping, same seam as `GeminiImageProvider.test.ts`
- **Command:** `cd packages/core && pnpm vitest run src/providers/metaMuse/MuseImageProvider.test.ts && cd ../../apps/worker && pnpm vitest run src/providers/imageProviders.test.ts`
- **Owner:** rolepod-builder

- **Done when:** a project with `imageProvider: "muse"` dispatches `SCENE_IMAGE` jobs to `MuseImageProvider`, proved by the test above.

### Task 4: Voice adapter (MuseVoiceProvider)
- **Delivers:** Burmese narration audio via Muse when `project.ttsEngine === "muse"` — only if Task 2's spike found it viable; otherwise, the `"muse"` option is removed from the voice picker instead.
- **Blocked by:** Task 2
- **Track:** B
- [ ] **Files:** `packages/core/src/providers/metaMuse/MuseVoiceProvider.ts` (new, only if spike succeeded), `packages/core/src/providers/metaMuse/MuseVoiceProvider.test.ts` (new), `apps/worker/src/providers/ttsProviders.ts`
- **Read first:** Task 2's receipt (the spike's findings and captured protocol details), `packages/core/src/providers/edge/EdgeTTSProvider.ts` or equivalent existing adapter for the `TTSProvider` interface shape, `packages/core/src/providers/types.ts:63-69`
- [ ] **Change:**
  - [ ] if Task 2 found Muse voice viable: implement `MuseVoiceProvider` against whatever session protocol the spike confirmed, matching `TTSProvider`'s `{ text, voice, ratePercent, format } -> { audio, durationSec, words }` shape; wire into `getTTSProviders` in `ttsProviders.ts` for `project.ttsEngine === "muse"`
  - [ ] if Task 2 found it non-viable: remove `"muse"` from the `ttsEngine` zod enum added in Task 1 and from the form's voice-provider picker (Task 7), and record why under Follow-ups
- [ ] **Test / evidence:** unit test against a fake client proving request/response mapping (viable path), or a one-line removal diff (non-viable path)
- **Command:** `cd packages/core && pnpm vitest run src/providers/metaMuse/MuseVoiceProvider.test.ts` (viable path) or `cd packages/core && pnpm vitest run src/schemas/project.test.ts` (non-viable path, confirming `"muse"` no longer parses for `ttsEngine`)
- **Owner:** rolepod-builder

- **Done when:** either a working `MuseVoiceProvider` passes its test, or the option is cleanly removed with no dangling references.

### Task 5: Motion adapter (MuseVideoProvider, image-skip capable)
- **Delivers:** a `VideoProvider`-conforming adapter that can generate a clip either from an existing scene image (normal path) or directly from a prompt + reference images with no image input (Muse-motion path).
- **Blocked by:** Task 1
- **Track:** A
- [ ] **Files:** `packages/core/src/providers/metaMuse/MuseVideoProvider.ts` (new), `packages/core/src/providers/metaMuse/MuseVideoProvider.test.ts` (new), `packages/core/src/providers/types.ts` (extend `VideoProvider.generate`'s request), `apps/worker/src/providers/videoProviders.ts`
- **Read first:** `packages/core/src/providers/types.ts:39-61` (`VideoProvider` interface), `packages/core/src/providers/fal/FalVideoProvider.ts` (existing adapter pattern), `apps/worker/src/providers/videoProviders.ts` (`getVideoProviders` dispatch)
- [ ] **Change:**
  - [ ] extend `VideoProvider.generate`'s request type: `image` becomes optional, add `refs?: { label: string; mime: string; data: Buffer; kind?: "character" | "object" }[]` (mirrors `ImageProvider.generate`'s existing `refs` shape) — every other provider's `generate` keeps requiring `image` in practice since only Muse is ever called without one
  - [ ] implement `MuseVideoProvider` against Meta's Muse Video 2 model (`muse-video-2.0`); when `req.image` is present, animate it; when absent, generate directly from `req.prompt` + `req.refs` + `req.durationSec`
  - [ ] wire into `getVideoProviders` in `videoProviders.ts` so `project.motionProvider === "muse"` dispatches to it (bypassing the existing fal/replicate/hf_space fallback ladder, a user choice, per spec Non-goals)
- [ ] **Test / evidence:** unit test proving both call shapes (with image, without image+refs) against a fake client
- **Command:** `cd packages/core && pnpm vitest run src/providers/metaMuse/MuseVideoProvider.test.ts && cd ../../apps/worker && pnpm vitest run src/providers/videoProviders.test.ts`
- **Owner:** rolepod-builder

- **Done when:** both call shapes are proven, and no existing `VideoProvider` implementation's tests broke from the interface's now-optional `image` field.

### Task 6: Pipeline skip-image branch
- **Delivers:** when `project.motionProvider === "muse"`, sub-clips are created with `imageSource: "MUSE_DIRECT"` (never `SCENE_IMAGE`/`FRESH`), capped at 5s each via the existing sub-clip-splitting mechanism, and `VIDEO_CLIP` jobs for those sub-clips call `MuseVideoProvider` with no image — reusing the scene's `imagePrompt` text and locked character/object reference images instead.
- **Blocked by:** Task 1, Task 5
- **Track:** A
- [ ] **Files:** `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/videoClip.ts`
- **Read first:** `apps/worker/src/processors/sceneScript.ts:660-690` (sub-clip `imageSource` mapping — the exact point to override for Muse motion, and where the per-sub-clip duration ceiling is enforced against `SCENE_MAX_SEC`), `apps/worker/src/processors/videoClip.ts` (how a sub-clip's selected image asset is currently loaded before calling a `VideoProvider`), `apps/web/src/app/api/projects/[id]/scenes/run/route.ts:133-187` (confirmed: its `imageSource === "SCENE_IMAGE"`/`!== "FRESH"` filters already skip enqueuing any `SCENE_IMAGE` job for a `MUSE_DIRECT` sub-clip with no changes needed to this file)
- [ ] **Change:**
  - [ ] in `sceneScript.ts`'s sub-clip creation (around line 678), when `project.motionProvider === "muse"`: force `imageSource: "MUSE_DIRECT"` for every sub-clip regardless of what the director LLM output, keep `imagePrompt` populated from the sub-clip's (or scene's) image prompt text as informational input for the video call, leave `imageStatus`/`selectedImageId` null
  - [ ] pass a per-provider sub-clip duration ceiling into the prompt/schema build (5s when `motionProvider === "muse"`, existing value otherwise) so the director's planned sub-clip lengths already fit before the existing splitting mechanism runs
  - [ ] in `videoClip.ts`, when `subClip.imageSource === "MUSE_DIRECT"`: skip loading a selected image asset, call `MuseVideoProvider.generate` with `image: undefined`, `refs` built from the project's locked character/object reference images (same ref-gathering already used for `SCENE_IMAGE` calls), `prompt: subClip.imagePrompt ?? scene.imagePrompt`, `durationSec: subClip.durationSec`
- [ ] **Test / evidence:** extend `backfillSubClips.test.ts`'s existing EDL-total-duration-match pattern with a Muse-motion scene whose sub-clips are all `MUSE_DIRECT` and ≤5s each, asserting (a) total duration matches the scene, (b) zero `Asset` rows of `kind: SCENE_IMAGE`/`SCENE_IMAGE_PROCESSED` exist for that scene
- **Command:** `cd apps/worker && pnpm vitest run src/processors/backfillSubClips.test.ts src/processors/videoClip.test.ts src/processors/sceneScript.ts`
- **Owner:** rolepod-builder

- **Done when:** the extended test passes, proving both the image-skip and the duration-split invariants from the spec's Desired behavior §2-3.

### Task 7: Project-creation form UI
- **Delivers:** `"Muse"` appears as a selectable option in the project-creation form's image-provider, voice-provider, and (new) motion-provider controls.
- **Blocked by:** Task 1
- **Track:** A
- [ ] **Files:** `apps/web/src/app/projects/new/NewProjectForm.tsx`
- **Read first:** `apps/web/src/app/projects/new/NewProjectForm.tsx` (existing `imageProvider`/`ttsEngine` select controls to copy the pattern from)
- [ ] **Change:**
  - [ ] add `"muse"` as an option in the existing image-provider and voice/TTS-engine selects
  - [ ] add a new motion-provider select (`"auto"` / `"muse"`), following the same control pattern
  - [ ] if Task 4 found Muse voice non-viable, this task's voice-provider select omits `"muse"` instead
- [ ] **Test / evidence:** Playwright smoke pass at Ship covering the three selects render and submit correctly (per the user's standing instruction to use Playwright, not the Chrome extension, for this feature's browser verification) — not a per-task browser test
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

## Follow-ups
(none yet)
