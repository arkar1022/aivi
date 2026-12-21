# Object References Plan (Phase 2 of 3)

**Goal:** A recurring non-character visual element (vehicle, prop, building, specific place) is detected by STORY_PLAN, tagged per scene by SCENE_SCRIPT, given a locked reference image the same way characters are, and sent as a reference with every scene image that shows it.
**Architecture:** Approach A from the spec: mirror Character. A new `StoryObject` table, a bare `Asset.objectId` column, `Scene.objectSlugs`, a parallel `objectImage.ts` processor on a new `object-image` queue, four object routes that copy the character routes, and an Objects section on the existing `/characters` page. `sceneImage.ts` puts locked object refs after the character refs under a joint 14-ref cap.
**Stack:** Prisma 5 on Postgres (`prisma db push`, no migration history), BullMQ, Next.js route handlers, zod, vitest (worker and web tests run against the docker postgres/redis/minio stack).

---

## Status
12/12 done · 0 running
- Task 1 — Prisma schema: `StoryObject`, `Scene.objectSlugs`, `Asset.objectId`, `OBJECT_IMAGE` enum values: done (`496dafc`)
- Task 2 — Core stored-row zod mirrors (`enums.ts`, `asset.ts`, `scene.ts`): done (`9ea6be7`)
- Task 3 — STORY_PLAN detects objects (core `storyPlan.ts` schema + worker `storyPlan.ts` prompt/JSON schema/persistence): done (`d53971f`)
- Task 4 — SCENE_SCRIPT tags scenes with object slugs (core `sceneBatch.ts` + worker `sceneScript.ts`): done (`b3047c8`)
- Task 5 — Image provider contract: optional ref `kind`, OpenAI object wording: done (`7ea5d33`)
- Task 6 — OBJECT_IMAGE job: `objectImage.ts` processor, `object-image` queue and worker wiring: done (`af7edec`)
- Task 7 — Scene images use locked objects (joint 14-ref cap, OBJECT_NOT_LOCKED, REFS_TRUNCATED): done (`03780e3`)
- Task 8 — Object routes: generate, PATCH, lock, upload (+ `getObjectImageQueue`): done (`e791531`)
- Task 9 — `GET /api/projects/:id` returns `project.objects`; StoryReview lists editable objects: done (`88c372f`)
- Task 10 — `/characters` page: Objects section and OBJECT_IMAGE SSE refresh: done (`c74f973`)
- Task 11 — Scenes page gate requires every object locked: done (`88c372f`)
- Task 12 — OBJECT_IMAGE in the editor media library and Ken Burns allowed kinds: done (`88c372f`)

## Source spec
`docs/rolepod/specs/object-references-2026-12-20.md` (APPROVED). Map: `docs/rolepod/maps/director-ai-expansion.md`, Phase 2 of 3. Phase 1 (`docs/rolepod/plans/2026-12-20-form-simplification.md`) has landed on this branch. Every Scene / sceneBatch / sceneScript reference below was re-read at its post-Phase-1 state (`Scene.speakerSlug`, `speaker_slug`, HARD RULE 9, `scriptStyle` option on `buildSceneBatchSchema`).

Tier: R4 (new DB table and enum values, LLM output contract, provider contract, four new authed routes).

## Tasks

### Task 1: Prisma schema: `StoryObject`, `Scene.objectSlugs`, `Asset.objectId`, `OBJECT_IMAGE` enum values
- **Delivers:** the additive schema every later task reads or writes, applied to the dev DB, plus the regenerated Prisma client (`prisma.storyObject`, `Asset.objectId`, `Scene.objectSlugs`, `AssetKind.OBJECT_IMAGE`, `JobType.OBJECT_IMAGE`).
- **Blocked by:** none
- [x] **Files:** `packages/db/prisma/schema.prisma`
- **Read first:** `schema.prisma`: `Character` (lines 174-197, the model and doc-comment pattern to copy), `Scene` (199-227, where `speakerSlug String?` from Phase 1 sits), `Asset` (229-248, bare `characterId String?`), enums `AssetKind` (58-70) and `JobType` (78-88).
- [x] **Change:**
  - [x] Add the spec's data shape exactly (Chosen approach, "Data shape (Prisma, additive)"):
    ```prisma
    enum AssetKind { … existing …  OBJECT_IMAGE }
    enum JobType   { … existing …  OBJECT_IMAGE }

    model Project {
      // … existing …
      objects StoryObject[]
    }

    /// Recurring non-character visual element (prop, vehicle, building,
    /// specific place). Created only by STORY_PLAN. Same staleness note as Character.
    model StoryObject {
      id                String   @id
      projectId         String
      project           Project  @relation(fields: [projectId], references: [id])
      slug              String   // o1..o8, stable id used in Scene.objectSlugs
      name              String   // narration language
      nameEn            String   // ref label in scene-image calls
      kind              String   // prop | vehicle | building | location | other (zod-validated, like Character.role)
      description       String
      imagePrompt       String   // editable
      visualAnchor      String
      referenceImageIds String[] @default([])
      lockedAssetId     String?
      order             Int

      @@unique([projectId, slug])
    }

    model Scene { // … existing …
      objectSlugs String[] @default([])
    }

    model Asset { // … existing …
      objectId String?   // bare, same pattern as characterId
    }
    ```
  - [x] Append `OBJECT_IMAGE` as the last value of both enums. Add `objectSlugs` after `characterSlugs`/`speakerSlug` in `Scene`, and `objectId` after `characterId` in `Asset`. Also update the trailing kind/type comments on `Asset.kind` and `Job.type`.
  - [x] Rollback first (spec Constraints, quoted): "**Rollback is code-only.** Keep the additive schema and the regenerated Prisma client, and revert the processors, routes and UI. Do not revert `schema.prisma`". State this in the receipt before running the push.
  - [x] Run the push **without** `--accept-data-loss`. This differs from Phase 1 Task 6 and is required by the spec criterion.
- [x] **Test / evidence:** evidence-after. Paste the push output into the receipt, showing only additive changes (one table, two columns, two enum values) and no data-loss prompt. Then `prisma.storyObject` exists in the generated client (checked by the typecheck in the Command).
- **Proof:** spec criterion "The schema change applies additively to the existing dev database with no data-loss prompt" :: `pnpm --filter @storyreel/db exec prisma db push`
- [x] **Command:** `pnpm --filter @storyreel/db exec prisma db push && pnpm --filter @storyreel/worker lint`
- **Owner:** rolepod-builder
- **Done when:** the push succeeds with no `--accept-data-loss` flag and no data-loss warning, and the worker typecheck is green (nothing consumes the new fields yet, so it should be unchanged).
- **On fail:** if `db push` asks to accept data loss or lists any drop, stop and return BLOCKED with the diff. Never add `--accept-data-loss`.

### Task 2: Core stored-row zod mirrors (`enums.ts`, `asset.ts`, `scene.ts`)
- **Delivers:** core zod mirrors that accept the new Prisma values: `assetKindSchema` / `jobTypeSchema` include `"OBJECT_IMAGE"`, `assetSchema.objectId`, and `sceneSchema.objectSlugs` defaulting to `[]`.
- **Blocked by:** Task 1 (mirrors the enum values and columns it adds)
- [x] **Files:** `packages/core/src/schemas/enums.ts`, `packages/core/src/schemas/asset.ts`, `packages/core/src/schemas/scene.ts`, `packages/core/src/schemas/scene.test.ts`, `packages/core/src/schemas/asset.test.ts`
- **Read first:** `enums.ts` lines 39-68 (`assetKindSchema`, `jobTypeSchema`). In `asset.ts`, copy `characterId: z.string().nullable().optional()`. In `scene.ts`, `speakerSlug` is the Phase 1 precedent.
- [x] **Change:**
  - [x] `enums.ts`: append `"OBJECT_IMAGE"` to `assetKindSchema` and to `jobTypeSchema`.
  - [x] `asset.ts`: add `objectId: z.string().nullable().optional(),` after `characterId`.
  - [x] `scene.ts`: add `objectSlugs: z.array(z.string()).default([]),` after `speakerSlug`. Spec Compatibility rule, quoted: "The stored-row zod schemas (`sceneSchema.objectSlugs`) default to `[]`."
- [x] **Test / evidence:** `scene.test.ts`: a row without `objectSlugs` parses to `objectSlugs: []`, and a row with `["o1"]` round-trips. `asset.test.ts`: `kind: "OBJECT_IMAGE"` with `objectId` set parses.
- [x] **Command:** `pnpm --filter @storyreel/core test -- scene asset`
- **Owner:** rolepod-builder
- **Done when:** the Command is green, and the existing scene/asset cases pass unedited.

### Task 3: STORY_PLAN detects objects (core `storyPlan.ts` schema + worker `storyPlan.ts` prompt/JSON schema/persistence)
- **Delivers:** STORY_PLAN output carries a required `objects` array. It is zod-validated and persisted as `StoryObject` rows in the same transaction as characters.
- **Blocked by:** Task 1 (`prisma.storyObject` delegate and the `@@unique([projectId, slug])` used by `skipDuplicates`)
- [x] **Files:** `packages/core/src/schemas/storyPlan.ts`, `packages/core/src/schemas/storyPlan.test.ts`, `apps/worker/src/processors/storyPlan.ts`, `apps/worker/src/processors/storyPlan.test.ts`
- **Read first:** core `storyPlan.ts` (whole file, 164 lines: `storyPlanCharacterSchema` and the character `superRefine` block, lines 83-125, are the pattern to copy). Worker `storyPlan.ts`: HARD RULES (lines 68-96), `storyPlanJsonSchema` (107-180), `buildFixtureStoryPlan` (250-282), the `$transaction` (417-436). In `sceneScript.test.ts`, lines 286-291 show how a test queues its own LLM result ahead of the processor's fixture (FIFO).
- [x] **Change:**
  - [x] Core: add `storyPlanObjectSchema = z.object({ slug, name, name_en, kind: z.enum(["prop","vehicle","building","location","other"]), description, visual_anchor, image_prompt, reference_image_ids: z.array(z.string()) })` (all strings except as noted) and export its type. Add `objects: z.array(storyPlanObjectSchema)` (required) to `baseStoryPlanSchema`.
  - [x] Core `superRefine`: mirror the character checks for objects, with paths `["objects", index, …]`. They cover `objects.length` > 8, a slug not matching `^o[1-8]$`, a duplicate slug, an empty `image_prompt` / `visual_anchor` (trimmed), and an unknown `reference_image_ids` entry.
  - [x] Worker prompt: add HARD RULE 12 after rule 11 (no renumbering), carrying the spec's rules, quoted: "create objects only for non-character visual elements that appear in 2+ scenes and whose exact look must match; fewer is better; at most 8; an empty array is valid; never a person or a creature that acts like a character (those are characters); a `location` object only for a specific recurring place whose exact look matters (for example "the family's teak house"), while generic places stay in `settings`". Add the field rules as well: `slug` is `o1..o8`, `name` is in the narration language, and `name_en` is English. `visual_anchor` is 15-30 words of English and is pasted into every scene that shows the object. `image_prompt` is in English and describes an object reference sheet. `kind` is one of `prop | vehicle | building | location | other`. `reference_image_ids` lists uploaded photos that show that object.
  - [x] Worker `storyPlanJsonSchema`: add `"objects"` to the top-level `required` and an `objects` array property. Each item has `additionalProperties: false`, all 8 keys required, and `kind` as a string `enum`. Spec High-risk, quoted: "`objects` is required in both JSON schemas, so the LLM must always emit it, even as `[]`."
  - [x] Worker `buildFixtureStoryPlan`: add `objects: []`. Spec Testing decisions, quoted: "`buildFixtureStoryPlan` returns `objects: []` … so existing mock-mode flows and tests stay green."
  - [x] Worker `$transaction`: add a third entry, `prisma.storyObject.createMany({ data: story.objects.map((o, index) => ({ id: randomUUID(), projectId, slug: o.slug, name: o.name, nameEn: o.name_en, kind: o.kind, description: o.description, imagePrompt: o.image_prompt, visualAnchor: o.visual_anchor, referenceImageIds: o.reference_image_ids, order: index })), skipDuplicates: true })`. Spec, quoted: "`@@unique([projectId, slug])` with `createMany({ skipDuplicates: true })` … makes a BullMQ re-delivery of STORY_PLAN idempotent for objects".
  - [x] Core `storyPlan.test.ts`: the shared `validPlan()` fixture gains `objects: []`, or no existing case would parse. This changes fixture data only, no assertions.
- [x] **Test / evidence:** TDD at the spec's seams (`buildStoryPlanSchema`; `processStoryPlan` with `MockLLMProvider`).
  - Core: new rejection cases mirroring the character ones: 9 objects, slug `o9`, duplicate `o1`, unknown `reference_image_ids`, empty `image_prompt`, empty `visual_anchor`, `kind: "animal"`. Plus one valid plan with 2 objects that round-trips.
  - Worker: (a) a queued plan with 2 objects persists 2 `StoryObject` rows ordered `o1, o2`, with `nameEn` / `kind` / `order` mapped. (b) The default fixture (`objects: []`) persists zero rows. Also clean up `storyObject` rows in `afterAll` before the project delete. Existing cases' assertions stay unedited.
- **Expected failing signal:** the new core cases fail with "Unrecognized key"/no issue for `objects`. The worker case finds 0 `StoryObject` rows.
- [x] **Command:** `pnpm --filter @storyreel/core test -- storyPlan && pnpm --filter @storyreel/worker test -- storyPlan`
- **Owner:** rolepod-builder
- **Done when:** both suites are green, every pre-existing case passes with unedited assertions, and `pnpm --filter @storyreel/worker lint` is green (the fixture satisfies the new `StoryPlan` type).

### Task 4: SCENE_SCRIPT tags scenes with object slugs (core `sceneBatch.ts` + worker `sceneScript.ts`)
- **Delivers:** each generated scene carries a required `objects` slug array, validated against the project's object slugs and persisted to `Scene.objectSlugs`.
- **Blocked by:** Task 1 (`Scene.objectSlugs` column, `prisma.storyObject` to read the object list)
- [x] **Files:** `packages/core/src/schemas/sceneBatch.ts`, `packages/core/src/schemas/sceneBatch.test.ts`, `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/sceneScript.test.ts`
- **Read first:** core `sceneBatch.ts` (whole, 128 lines; the post-Phase-1 `characters` check at lines 109-117 is the pattern). Worker `sceneScript.ts`: rule 6 and rule 9 (lines 150, 156), `sceneBatchJsonSchema` (160-207), `SceneScriptUserInput` / `buildUserInput` (209-252), `buildFixtureSceneBatch` (282-310), the character load (366-367), the `buildSceneBatchSchema` call (419-425), the persisted `data` object (504-524). In `sceneScript.test.ts`, the hand-built scene literals at lines 291-325 and around 424.
- [x] **Change:**
  - [x] Core: `sceneBatchSceneSchema` gains `objects: z.array(z.string())` (required), placed after `speaker_slug`. `buildSceneBatchSchema` opts gain `knownObjectSlugs?: string[]` (default `[]`). In `superRefine`, every `scene.objects` slug not in that set adds an issue at `["scenes", index, "objects", i]` with message `` `object slug "${slug}" is not in the supplied set` ``.
  - [x] Worker: load `prisma.storyObject.findMany({ where: { projectId }, orderBy: { order: "asc" } })` next to the character load. Pass `knownObjectSlugs` to `buildSceneBatchSchema`.
  - [x] Worker user input, quoting the spec: "The user input gains `known_object_slugs` and an `objects` list (slug, name_en, kind, visual_anchor, description)". Add both to `SceneScriptUserInput` and `buildUserInput`.
  - [x] Worker prompt: add HARD RULE 10 after rule 9. It covers the spec's sentence, quoted: "Each scene output gains a required `objects` array of object slugs visible in the frame. The prompt says at most 3, paste each object's `visual_anchor` into `image_prompt` and name it by `name_en`." Wording: "10. objects: slugs of story-plan objects visible in the frame (from known_object_slugs only), at most 3; use [] when none is visible. For every object in the scene, paste its visual_anchor verbatim into image_prompt and name it by name_en."
  - [x] Worker `sceneBatchJsonSchema`: add `"objects"` to the per-scene `required` after `"speaker_slug"`, plus `objects: { type: "array", items: { type: "string" } }`.
  - [x] Worker fixture: `buildFixtureSceneBatch` pushes `objects: []`. Persisted `data` gains `objectSlugs: scene.objects`.
  - [x] Test fixture data only: add `objects: []` to `baseScene()` in `sceneBatch.test.ts` and to every hand-built scene literal in `sceneScript.test.ts` (the two `llm.queueResult({ scenes: [...] })` blocks). Without it, the queued result fails zod, the repair call consumes the processor's fixture, and the Phase 1 speaker assertions break. No assertion is edited.
- [x] **Test / evidence:** core `sceneBatch.test.ts`: object slug `o9` with `knownObjectSlugs: ["o1"]` is rejected, `["o1"]` passes, and `[]` passes with no `knownObjectSlugs` given. Worker `sceneScript.test.ts`: one new case seeds a `StoryObject` `o1` and queues a batch whose scene 1 has `objects: ["o1"]`. It asserts `Scene.objectSlugs` equals `["o1"]` and that the recorded user input JSON contains `known_object_slugs: ["o1"]` (use the existing `RecordingMockLLMProvider`).
- **Expected failing signal:** the new core case does not throw. The worker case reads `objectSlugs: []`.
- [x] **Command:** `pnpm --filter @storyreel/core test -- sceneBatch && pnpm --filter @storyreel/worker test -- sceneScript`
- **Owner:** rolepod-builder
- **Done when:** both suites are green, the pre-existing assertions are unedited, and `pnpm --filter @storyreel/worker lint` is green.

### Task 5: Image provider contract: optional ref `kind`, OpenAI object wording
- **Delivers:** `ImageProvider.generate`'s ref item accepts `kind?: "character" | "object"`. `OpenAIImageProvider` words object refs as objects and leaves every other ref's wording byte-identical.
- **Blocked by:** none
- [x] **Files:** `packages/core/src/providers/types.ts`, `packages/core/src/providers/openai/OpenAIImageProvider.ts`, `packages/core/src/providers/openai/OpenAIImageProvider.test.ts`
- **Read first:** `types.ts` lines 25-37. `OpenAIImageProvider.ts` lines 118-180 (injectable `client` in the constructor; ref wording at 142-145). `packages/core/src/providers/cloudflare/CloudflareImageProvider.test.ts` is the provider-unit-test style to copy.
- [x] **Change:**
  - [x] `types.ts`: `refs: { label: string; mime: string; data: Buffer; kind?: "character" | "object" }[]`.
  - [x] `OpenAIImageProvider.ts`: when `ref.kind === "object"`, the line reads `` `Reference image for ${ref.label}: preserve this object's exact appearance.` ``. Otherwise it stays the current `` `Reference image for ${ref.label}: preserve this character's appearance.` ``. Spec Chosen approach, quoted: "`OpenAIImageProvider` uses "preserve this object's exact appearance" when `kind === "object"`, and its wording is unchanged otherwise. `GeminiImageProvider`'s wording is already neutral. `CloudflareImageProvider` is unchanged."
- [x] **Test / evidence:** new `OpenAIImageProvider.test.ts` with a fake injected `client` that records `images.edit` params. It asserts (a) a ref with no `kind` yields the exact character sentence, (b) `kind: "object"` yields the object sentence, (c) the order of mixed refs is preserved in the prompt, and (d) more than 16 refs still throws `BAD_INPUT`. Mock only the SDK client (an external boundary).
- [x] **Command:** `pnpm --filter @storyreel/core test -- OpenAIImageProvider`
- **Owner:** rolepod-builder
- **Done when:** the Command is green and `git diff` shows the Gemini and Cloudflare providers untouched.

### Task 6: OBJECT_IMAGE job: `objectImage.ts` processor, `object-image` queue and worker wiring
- **Delivers:** `processObjectImage` generates, dedupes, reuses and versions `Asset(kind=OBJECT_IMAGE, objectId=…)`, and the worker consumes the new `object-image` queue.
- **Blocked by:** Task 1 (`AssetKind.OBJECT_IMAGE`, `JobType.OBJECT_IMAGE`, `Asset.objectId`, `prisma.storyObject`)
- [x] **Files:** `apps/worker/src/processors/objectImage.ts`, `apps/worker/src/processors/objectImage.test.ts`, `apps/worker/src/queues.ts`, `apps/worker/src/index.ts`, `apps/worker/src/providers/imageProviders.ts`, `apps/worker/src/lib/crossProjectReuse.ts`, `packages/core/src/pipeline/credentialScheduler.ts`
- **Read first:** `characterImage.ts` (whole, 327 lines). It is the structure to copy and must NOT be edited (spec Constraints: "No-touch: `characterImage.ts`"). Also read `characterImage.test.ts` (whole, 251 lines; the three cases to copy) and `index.ts` lines 238-246 (the `character-image` Worker block).
- [x] **Change:**
  - [x] `objectImage.ts`: `objectImagePayloadSchema = { jobId, projectId, objectId, forceRegenerate?: boolean }`. `processObjectImage(payload, { prisma, publisher, s3? })` mirrors `processCharacterImage` step for step: load the `StoryObject` and its `referenceImageIds` refs, build the prompt, compute `inputHash` with the identical formula (`["openai-image", model, quality, prompt, sortedRefIds, aspectRatio].join("|")`), dedupe on `{ objectId, kind: "OBJECT_IMAGE", inputHash }` unless `forceRegenerate`, and try `findReusableImageAsset(kind "OBJECT_IMAGE")` only when there are no refs and no `forceRegenerate`. After that it calls `getImageProviders(prisma, { jobType: "OBJECT_IMAGE" }, project.imageProvider)` through `runWithProviders`, uploads to `projects/${projectId}/objects/${objectId}/${inputHash}.png`, saves a versioned `Asset` with `objectId` set and `characterId` unset, and records usage. It keeps the same RUNNING/SUCCEEDED/FAILED JobEvents and publishes SSE with `type: "OBJECT_IMAGE"`.
  - [x] Object sheet prompt, quoting the spec: ""Create an object reference image. {imagePrompt}". The framing line depends on `kind`: `location`/`building` → "establishing view, no people"; others → "single object only, three-quarter view, plain light background, even soft lighting, no people". Then "no text, no watermark. STYLE: {style_block}"." Lay it out like `buildCharacterPrompt`. When refs exist, add the line "Match the shape, colors and details of the attached reference photo(s), redrawn in the project style." (plan-chosen wording; see Spec coverage). Object-sheet refs use `label: ""`, as character-sheet refs do.
  - [x] `queues.ts`: add `"object-image"` to `QUEUE_NAMES` after `"character-image"`.
  - [x] `index.ts`: add an `else if (name === "object-image")` Worker block parsing `objectImagePayloadSchema` and calling `processObjectImage` with concurrency 4, copied from the `character-image` block.
  - [x] `imageProviders.ts`: `ImageJobType = "SCENE_IMAGE" | "CHARACTER_IMAGE" | "OBJECT_IMAGE"`.
  - [x] `crossProjectReuse.ts`: widen the `kind` union to include `"OBJECT_IMAGE"`.
  - [x] `credentialScheduler.ts`: `JOB_TIMEOUT_MS_BY_TYPE` gains `OBJECT_IMAGE: 120_000`, the same value as `CHARACTER_IMAGE`.
- [x] **Test / evidence:** new `objectImage.test.ts`. Spec Testing decisions, quoted: "a structural copy of `characterImage.test.ts`'s three cases (generate with a fetchable object and a non-empty inputHash, dedupe with no second provider call, `forceRegenerate` making a new version), plus one cross-project reuse case. It asserts `Asset.kind === "OBJECT_IMAGE"`, that `objectId` is set and that `characterId` is null." The reuse case seeds a second project for the same user with a GENERATED `OBJECT_IMAGE` asset whose `params.prompt` / `params.aspectRatio` match. It asserts `costUsd` 0, `params.reusedFromAssetId`, and no provider call. The test seeds its own `StoryObject` row.
- [x] **Command:** `pnpm --filter @storyreel/worker test -- objectImage && pnpm --filter @storyreel/worker lint && pnpm --filter @storyreel/core lint`
- **Owner:** rolepod-builder
- **Done when:** all four cases are green, both typechecks are green, and `git diff --stat` shows `characterImage.ts` untouched.

### Task 7: Scene images use locked objects (joint 14-ref cap, OBJECT_NOT_LOCKED, REFS_TRUNCATED)
- **Delivers:** `processSceneImage` sends character refs, then object refs, capped at 14 in total. It skips a scene that has an unlocked in-cap object and leaves character-only scenes byte-identical to today.
- **Blocked by:** Task 1 (`Scene.objectSlugs`, `prisma.storyObject`), Task 5 (ref `kind` field)
- [x] **Files:** `apps/worker/src/processors/sceneImage.ts`, `apps/worker/src/processors/sceneImage.test.ts`
- **Read first:** `sceneImage.ts` lines 63-78 (`buildScenePrompt`), 150-201 (character resolve, cap, CHARACTER_NOT_LOCKED skip, `inputHash`), 229-246 (ref build). `sceneImage.test.ts` lines 40-195 (seed + `generateSpy`) and 249-285 (the CHARACTER_NOT_LOCKED case to mirror).
- [x] **Change:** (spec Desired behavior, "Scene images use locked objects", quoted throughout)
  - [x] Keep `orderedCharacters` (slice 0..14) and the CHARACTER_NOT_LOCKED branch exactly as they are, and run that branch first. Spec: "Unlocked characters are checked first, so a scene with both gets the character message."
  - [x] Resolve objects: when `scene.objectSlugs.length > 0`, query `prisma.storyObject.findMany({ where: { projectId, slug: { in: scene.objectSlugs } } })`. Map them in `objectSlugs` order with unknown slugs dropped, then compute `inCapObjects = ordered.slice(0, 14 - orderedCharacters.length)` and `droppedObjects` = the rest. Spec: "fill the remaining slots of a **joint 14-reference cap**. Characters always come first."
  - [x] Any unlocked object in `inCapObjects` produces a warn JobEvent `OBJECT_NOT_LOCKED` with `data: { objectSlugs: [...] }`, then `imageStatus=PENDING`, `Job.status=SUCCEEDED` and SSE `SKIPPED`. This is the same shape as `CHARACTER_NOT_LOCKED`, and the job returns `{ deduped: false, skipped: true }`.
  - [x] After both lock checks pass, emit an info JobEvent `REFS_TRUNCATED` with `data: { droppedObjectSlugs }` when `droppedObjects.length > 0`. That happens before the dedupe check, so a skipped scene's event list stays `["RUNNING", "<X>_NOT_LOCKED"]` like today.
  - [x] `inputHash`: the sorted union of character and in-cap object locked asset ids, joined the same way. For a character-only scene the union equals today's set, so the hash is unchanged. Spec: "`inputHash` folds in the sorted union of character and object locked asset ids."
  - [x] Refs: character refs keep exactly today's shape, `{ label, mime, data }` with no `kind` key, so they stay byte-identical. They are followed by object refs `{ label: object.nameEn, mime: "image/png", data, kind: "object" }`. `Asset.params.lockedAssetIds` stores the sorted union.
  - [x] Prompt: only when at least one object ref is attached, `buildScenePrompt` appends one extra sentence to the consistency paragraph: "Keep every referenced object exactly consistent with its reference image (shape, colors, materials, markings)." (plan-chosen wording). With no object refs the prompt string is unchanged. Spec: "When at least one object ref is attached, the scene prompt gets one extra consistency sentence for objects."
  - [x] Update the function doc comment to name the joint cap.
- [x] **Test / evidence:** four new cases. Seam: `processSceneImage` with `generateSpy` on the mock provider.
  - (a) Mixed refs: 1 locked character and 2 locked objects. The spy receives 3 refs in character → object order, the object labels are their `nameEn` with `kind: "object"`, and the character ref has no `kind`.
  - (b) Joint cap: 10 locked characters and 5 locked objects. The spy receives 14 refs (10 + 4), and a `REFS_TRUNCATED` event has `droppedObjectSlugs` equal to the 5th slug.
  - (c) OBJECT_NOT_LOCKED: events `["RUNNING", "OBJECT_NOT_LOCKED"]` with `data.objectSlugs`, `imageStatus=PENDING`, `Job.status=SUCCEEDED`, no spy call.
  - (d) Character-only pin: recompute today's formula inline in the test (`sha256(["openai-image", model, quality, prompt, sortedCharLockedIds.join(","), aspectRatio].join("|"))` with the pre-change prompt text). Assert the created asset's `inputHash` and `params.prompt` equal it.
  - All 4 existing cases pass with unedited assertions. Clean up seeded `storyObject` rows in `afterAll`.
- **Expected failing signal:** (a) the spy sees 1 ref. (c) the scene is generated and not skipped.
- [x] **Command:** `pnpm --filter @storyreel/worker test -- sceneImage`
- **Owner:** rolepod-builder
- **Done when:** the Command is green, and the existing CHARACTER_NOT_LOCKED / generate / force / fail cases are unedited and green.

### Task 8: Object routes: generate, PATCH, lock, upload (+ `getObjectImageQueue`)
- **Delivers:** four authed object routes that mirror the character routes, with the same auth/404 shape, and their route tests.
- **Blocked by:** Task 1 (`prisma.storyObject`, `Asset.objectId`, `OBJECT_IMAGE` enums), Task 6 (the `object-image` queue name and the `{ jobId, projectId, objectId, forceRegenerate? }` payload contract)
- [x] **Files:** `apps/web/src/lib/queueClient.ts`, `apps/web/src/app/api/projects/[id]/objects/generate/route.ts`, `apps/web/src/app/api/projects/[id]/objects/generate/route.test.ts`, `apps/web/src/app/api/projects/[id]/objects/[oid]/route.ts`, `apps/web/src/app/api/projects/[id]/objects/[oid]/route.test.ts`, `apps/web/src/app/api/projects/[id]/objects/[oid]/lock/route.ts`, `apps/web/src/app/api/projects/[id]/objects/[oid]/lock/route.test.ts`, `apps/web/src/app/api/projects/[id]/objects/[oid]/upload/route.ts`, `apps/web/src/app/api/projects/[id]/objects/[oid]/upload/route.test.ts`
- **Read first:** the four `apps/web/src/app/api/projects/[id]/characters/**/route.ts` files and their `route.test.ts` files. They are the exact pattern to copy one for one and must not be edited. Also `queueClient.ts` lines 35-43 (`getCharacterImageQueue`).
- [x] **Change:**
  - [x] `queueClient.ts`: add a `getObjectImageQueue()` singleton on `"object-image"`, copied from `getCharacterImageQueue`.
  - [x] `objects/generate`: body `{ ids?: string[], force?: boolean }`, then `auth()` → 401, `requireProjectOwner` → 404, `checkBudget` → 402, `getConcurrentPipelineStatus` → 429, the same order as characters. Use `prisma.storyObject.findMany` ordered by `order`. Idempotency key `sha256("OBJECT_IMAGE:" + object.id)`, or with a `randomUUID()` suffix plus `forceRegenerate: true` when `force`. Create `Job{ type: "OBJECT_IMAGE", maxAttempts: 4 }` and enqueue `"object-image-job"` with `{ jobId, projectId, objectId }`. Respond 202 `{ jobs }`.
  - [x] `objects/[oid]` PATCH: body is an inline zod `z.object({ name, description, imagePrompt, visualAnchor }).partial()`, all strings. No core schema is added. Update `prisma.storyObject.update({ where: { id: oid, projectId } })`, with a catch mapping to 404. Respond `{ object }`.
  - [x] `objects/[oid]/lock`: body `{ assetId }`. The asset must satisfy `prisma.asset.findFirst({ where: { id: assetId, objectId: oid, projectId } })`, else 404. Then update `lockedAssetId` scoped `{ id: oid, projectId }`. Spec High-risk, quoted: "The lock route must check `Asset.objectId`, so a character's or another project's asset cannot be locked onto an object."
  - [x] `objects/[oid]/upload`: the same `bodySchema` including the filename path-traversal guard (quoted: "The upload route keeps the filename path-traversal guard"). Look up the object scoped to the project (404 otherwise), use key `projects/${projectId}/objects/${oid}/uploads/${randomUUID()}-${filename}`, presign, and create `Asset{ kind: "OBJECT_IMAGE", source: "MANUAL_UPLOAD", objectId: oid, version: next }`.
- [x] **Test / evidence:** route handlers called directly, with `vi.mock` on `auth` (as the character route tests do), against live Postgres.
  - generate: 401, 404 for another user's project, 402 budget, 202 creating an `OBJECT_IMAGE` Job, 429 concurrency.
  - PATCH: 401, 200 persists `imagePrompt`, 404 for another user, 404 for an `oid` from another project, 400 for a wrong type.
  - lock: 401, 200 persists, 404 for an asset of a different object, 404 for a character's `CHARACTER_IMAGE` asset, 404 for another project's object asset, 404 for another user.
  - upload: 401, 200 creates an `OBJECT_IMAGE` / `MANUAL_UPLOAD` row with `objectId`, 400 for a traversal filename, 404 for another user, 404 for another project's `oid`.
  - The generate test mocks the queue exactly as `characters/generate/route.test.ts` does.
- [x] **Command:** `pnpm --filter @storyreel/web test -- objects`
- **Owner:** rolepod-builder
- **Done when:** all four route test files are green and `git diff --stat` shows no `characters/**` route file changed.

### Task 9: `GET /api/projects/:id` returns `project.objects`; StoryReview lists editable objects
- **Delivers:** the project state response gains `project.objects` (additive), and `/projects/:id/story` shows object cards that use the same editable fields as character cards.
- **Blocked by:** Task 8 (`PATCH /api/projects/:id/objects/:oid`, which the cards save to)
- [x] **Files:** `apps/web/src/app/api/projects/[id]/route.ts`, `apps/web/src/app/projects/[id]/story/page.tsx`, `apps/web/src/app/projects/[id]/story/StoryReview.tsx`
- **Read first:** `[id]/route.ts` lines 13-47 (GET `include`). `story/page.tsx` lines 29-45 (the `characters` select) and line 76. `StoryReview.tsx` lines 29-37 and 65-73 (types), 95-112 (`refetchProject`), 320-333 (character list), 362-413 (`CharacterCardItem`, the card to copy).
- [x] **Change:**
  - [x] GET: `include: { characters: true, objects: { orderBy: { order: "asc" } }, scenes: true, references: true }`. This is additive, and no existing key changes.
  - [x] `story/page.tsx`: select `objects: { select: { id, slug, name, kind, description, imagePrompt, visualAnchor, order }, orderBy: { order: "asc" } }` and pass `initialObjects`.
  - [x] `StoryReview.tsx`: add an `ObjectCard` type and `objects` state, and have `refetchProject` set `data.project.objects ?? []`. Under the character list, render an "Objects" list only when `objects.length > 0`, using an `ObjectCardItem` that copies `CharacterCardItem` (fields name / description / imagePrompt, saved on blur via `PATCH /api/projects/:id/objects/:oid`, reading `data.object`) and shows `kind`. `CharacterCardItem` itself is not changed.
- [x] **Test / evidence:** evidence-after. Run the typecheck. The GET response's additive key is covered by the manual Verify run (spec: "No permanent E2E. The UI section is observed once at Verify"). Write "not observed" in the receipt.
- [x] **Command:** `pnpm --filter @storyreel/web lint`
- **Owner:** rolepod-builder
- **Done when:** the typecheck is green, and a zero-object project renders no Objects list (by reading the JSX: the list is gated on `objects.length > 0`).

### Task 10: `/characters` page: Objects section and OBJECT_IMAGE SSE refresh
- **Delivers:** the characters board shows an "Objects" section under the characters, using the same card actions (Generate/Regenerate, takes, Lock this one, upload). The section is hidden when the project has no objects, and the board refreshes on `OBJECT_IMAGE` SSE messages.
- **Blocked by:** Task 8 (the four object routes the cards call)
- [x] **Files:** `apps/web/src/app/projects/[id]/characters/page.tsx`, `apps/web/src/app/projects/[id]/characters/CharacterBoard.tsx`
- **Read first:** `characters/page.tsx` (whole, 90 lines: the characters query plus a scoped `CHARACTER_IMAGE` asset query grouped in memory, the pattern to repeat for objects). `CharacterBoard.tsx` (whole, 288 lines): the SSE filter at line 85, `allLocked` at 102, and `CharacterCard` at 124-288, the card to copy.
- [x] **Change:** (spec Constraints, quoted: "`CharacterBoard.tsx` and `characters/page.tsx` only gain the Objects section and the SSE type, with no change to character cards.")
  - [x] `page.tsx`: query `prisma.storyObject.findMany({ where: { projectId }, select: { id, slug, name, kind, lockedAssetId, order }, orderBy: { order: "asc" } })`. Query their `OBJECT_IMAGE` assets by `objectId` in a second scoped query, group them in memory, and pass `initialObjects` to `CharacterBoard`.
  - [x] `CharacterBoard.tsx`: the `initialObjects` prop defaults to `[]`. The SSE filter accepts `message.type === "CHARACTER_IMAGE" || message.type === "OBJECT_IMAGE"`. Add an `ObjectCard` component, a structural copy of `CharacterCard` that calls the `/objects/...` URLs and shows the object's `kind`. Render `<h2>Objects</h2>` and its list only when `initialObjects.length > 0`. `CharacterCard` is not edited.
  - [x] Footer gate: `allLocked` also requires every object to be locked. With zero objects the footer text is unchanged. With objects, the locked text reads "Every character and object is locked." and the unlocked hint reads "Generate and lock a reference take for every character and object above before continuing to scenes." (plan-chosen text; see Spec coverage).
- [x] **Test / evidence:** evidence-after with the typecheck. The UI is not observed in this task (spec: observed once at Verify through the manual dev-stack run). The receipt says "not observed".
- [x] **Command:** `pnpm --filter @storyreel/web lint`
- **Owner:** rolepod-builder
- **Done when:** the typecheck is green, and `git diff` of `CharacterBoard.tsx` shows no line changed inside `CharacterCard`.

### Task 11: Scenes page gate requires every object locked
- **Delivers:** "every character locked" becomes "every character and every object locked" on `/scenes`, and the banner names objects when the project has any.
- **Blocked by:** Task 1 (`Project.objects` relation for the select)
- [x] **Files:** `apps/web/src/app/projects/[id]/scenes/page.tsx`, `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx`
- **Read first:** `scenes/page.tsx` lines 45-76 (project select) and 226-252 (`allCharactersLocked` and the `SceneBoard` props). `SceneBoard.tsx` lines 215-229 (props), 785-790 (banner), and 882-905 (the three buttons gated on `allCharactersLocked`).
- [x] **Change:**
  - [x] `page.tsx`: select `objects: { select: { lockedAssetId: true } }`. Compute `allCharactersLocked = characters.every(locked) && objects.every(locked)` and `hasObjects = objects.length > 0`, and pass `hasObjects`. The prop name is kept so the three button gates are untouched, and its doc comment is updated to say it covers objects too.
  - [x] `SceneBoard.tsx`: add a `hasObjects: boolean` prop. The banner is old → new, quoted below; the new text shows only when `hasObjects`, and otherwise the old text is byte-identical (spec invariant: zero objects means the UI is unchanged).
    ```
    old: One or more characters aren't locked yet, so image generation will silently do nothing for scenes that use them. Go lock them first →
    new: One or more characters or objects aren't locked yet, so image generation will silently do nothing for scenes that use them. Go lock them first →
    ```
- [x] **Test / evidence:** evidence-after with the typecheck. The gate is observed at Verify. The spec criterion is "Generate, then Lock, enables the scenes gate only when every character and object is locked" (manual).
- [x] **Command:** `pnpm --filter @storyreel/web lint`
- **Owner:** rolepod-builder
- **Done when:** the typecheck is green and, for `hasObjects === false`, the banner string is unchanged.

### Task 12: OBJECT_IMAGE in the editor media library and Ken Burns allowed kinds
- **Delivers:** locked/generated object takes appear in the editor media library and can be turned into a Ken Burns clip, the same as `CHARACTER_IMAGE`.
- **Blocked by:** Task 1 (`AssetKind.OBJECT_IMAGE`)
- [x] **Files:** `apps/web/src/app/projects/[id]/editor/MediaLibraryPanel.tsx`, `apps/web/src/app/api/projects/[id]/media/ken-burns/route.ts`
- **Read first:** `MediaLibraryPanel.tsx` line 43 (`IMAGE_KINDS`). `ken-burns/route.ts` lines 21-48 (doc comment and `IMAGE_ASSET_KINDS`).
- [x] **Change:** add `"OBJECT_IMAGE"` after `"CHARACTER_IMAGE"` in both lists, and update the ken-burns doc comment's kind list.
- [x] **Test / evidence:** a string-list addition, so the check is mechanical. Run the typecheck plus the existing ken-burns route tests (unchanged, still green).
- [x] **Command:** `pnpm --filter @storyreel/web lint && pnpm --filter @storyreel/web test -- ken-burns`
- **Owner:** rolepod-builder
- **Done when:** the Command is green.

## High-risk surfaces touched
- DB schema change (new table, new columns, two new enum values, no migration history) → Task 1. Every consumer of the new client → Task 2, Task 3, Task 4, Task 6, Task 7, Task 8.
- LLM prompt/schema contract (OpenAI strict JSON schema, `objects` required in both schemas) → Task 3, Task 4
- Auth on new routes (`auth()` + `requireProjectOwner`, foreign id → 404, lock checks `Asset.objectId`, upload filename traversal guard) → Task 8
- Image provider contract change (ref `kind`) → Task 5, Task 7
- Paid-provider cost shift (scenes with object refs leave free Cloudflare for OpenAI under `auto`; one sheet generation per object) → Task 6, Task 7. The spec accepted this ("Accepted as the cost of consistency"), so there is nothing to pin.

## Spec coverage (both directions)
- STORY_PLAN `objects` array, prompt rules, `StoryObject` rows in the same transaction → Task 3
- Story-plan schema rejections (>8, slug regex, duplicate, unknown ref id, empty prompt/anchor, unknown kind) → Task 3
- SCENE_SCRIPT `objects` per scene, prompt rule, `known_object_slugs` + `objects` input, `Scene.objectSlugs` → Task 4
- Scene-batch rejects unknown object slug → Task 4
- OBJECT_IMAGE job, `object-image` queue, `objectImage.ts` (generate/dedupe/reuse/force, `type: "OBJECT_IMAGE"`) → Task 6
- Four object routes with the same auth/404 shape, lock checks `objectId` → Task 8
- UI Objects section on `/characters` + SSE type; StoryReview object cards → Task 10, Task 9
- Scene images: joint 14 cap, characters first, OBJECT_NOT_LOCKED, object label/kind, extra prompt sentence, union `inputHash`, REFS_TRUNCATED → Task 7 (provider wording → Task 5)
- Scenes page gate + banner → Task 11
- `GET /api/projects/:id` gains `project.objects` → Task 9
- Affected consumers `core/schemas/enums.ts`, `asset.ts`, `scene.ts` → Task 2; `crossProjectReuse.ts`, `imageProviders.ts`, `credentialScheduler.ts`, `queues.ts`, `index.ts` → Task 6; `queueClient.ts` → Task 8; `MediaLibraryPanel.tsx`, `media/ken-burns` → Task 12
- Zero-objects invariant (byte-identical prompt/refs/hash/events/UI) → Task 7 (pinned hash case), Task 10 / Task 11 (unchanged text when no objects), Task 9 (list hidden)
- `db push` with no data-loss prompt → Task 1
- Typecheck clean (`pnpm lint`) → every task's own lint plus the Done criteria
- Plan-chosen wording the spec does not fix (owners use it verbatim): the object-sheet ref-photo line (Task 6), the scene-prompt object consistency sentence (Task 7), the `/characters` footer text with objects (Task 10). Showing the banner text only when `hasObjects` (Task 11) reconciles the spec's "banner text that names objects" with its zero-objects-UI-unchanged invariant.
- Also touched, not in the spec's consumer list: `apps/web/src/app/projects/[id]/story/page.tsx` (Task 9; StoryReview's initial props) and `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx` (Task 11; the banner lives there).

## Parallel layout
Sequential: one owner (`rolepod-builder`), one checkout on `director-ai-expansion`, built in task-number order. The Blocked-by graph has several roots (Task 1, Task 5), but the map's ground rule keeps this phase sequential. The shared prompt/schema files (`storyPlan.ts`, `sceneScript.ts`, `sceneBatch.ts`) are each owned by exactly one task, so no file is split across owners.

## Ship groups
- **Ship group:** object pipeline — Task 1, Task 3, Task 4, Task 6, Task 7, Task 8 — seam: the `StoryObject` row shape, `Scene.objectSlugs`, the `object-image` payload `{ jobId, projectId, objectId, forceRegenerate? }`, and `Asset.objectId` ownership.
- **Ship group:** ref contract — Task 5, Task 7 — seam: `refs[].kind?: "character" | "object"`.

## Done criteria
Every task is done, and all of the following hold:
- `pnpm lint` is green across the workspace.
- `pnpm --filter @storyreel/worker test` passes with no existing assertion edited in `sceneImage.test.ts`, `characterImage.test.ts`, `storyPlan.test.ts` or `sceneScript.test.ts`. Only scene/plan fixture literals gain `objects: []`, per Tasks 3 and 4.
- At Verify, a manual dev-stack run confirms the following. An existing project shows no Objects section and an unchanged scenes gate. A new project whose STORY_PLAN detects an object shows it, and Generate → Lock enables the scenes gate only once everything is locked.
- The phase-end spec-lens review checks the zero-objects invariant and that no Character file's behavior changed (spec Testing decisions).

## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix →
re-run the same Command). Count failed fixes for the same unresolved repro or
criterion across owners and phases. After 2 failures, get one Second opinion;
attempts 3 and 4 require a fresh trace and use its advice. No usable advisor
means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user.
Keep review rounds separate; they never reset fix attempts. Also stop on
oscillation (a fix for one task reopens another). A task needing a
different fallback states it in its **On fail:**.
- If the same spec clause trips two different tasks, stop and re-read the spec section with the user before continuing (the spec is the suspect).
- If a worker or web test fails because the docker postgres/redis/minio stack is down, that is an environment failure and not a fix attempt. Name it `RUN NEEDED: <command>` and do not count it.

## Risks
- Hand-built LLM fixtures in existing tests lack `objects` and silently fall through to the repair path. Tasks 3 and 4 name every such literal. The On-fail check is to grep test files for `speaker_slug:` / `voice_hint:` literals missing `objects`.
- The OpenAI strict schema rejects the new `objects` schema shape. Fallback: Task 3/4 owners run one real-provider smoke at Verify, and until then the mock path proves the shape.
- The `db push` local DB has drifted. Task 1's On fail stops before any data loss.

## Changes during build
Changes during build holds one line per task (`- Task N (`sha`): <verdict> -> <task file>`, at most 300 chars) and one line per deviation; review rounds, findings and handoffs live in the task file, never here. Empty until the build starts.
- Plan base: `e4edfa8140daa93e3222afe9d0fcd205ae3eeb90` (`git rev-parse HEAD` on `director-ai-expansion` at plan time, Phase 1's 11 commits included). The working tree also carries many uncommitted pre-existing edits (for example `characterImage.ts`, `sceneImage.ts`, `CharacterBoard.tsx`, and the untracked `crossProjectReuse.ts` / `OpenAIImageProvider.ts`). This plan was written against that on-disk state, and none of those edits are reverted.

- Task 1 (`496dafc`): COMPLETED (additive push verified); worker typecheck expected red until Task 2 gate: soft · tests 33 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-01.md

- Task 2 (`9ea6be7`): COMPLETED gate: soft · tests 37 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-02.md

- Task 3 (`d53971f`): COMPLETED gate: soft · tests 45 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-03.md

- Task 4 (`b3047c8`): COMPLETED gate: soft · tests 43 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-04.md

- Task 5 (`7ea5d33`): COMPLETED gate: soft · tests 35 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-05.md

- Task 6 (`af7edec`): COMPLETED gate: soft · tests 33 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-06.md

- Task 7 (`03780e3`): COMPLETED gate: no record -> docs/rolepod/tasks/2026-12-20-object-references/task-07.md

- Task 10 (`c74f973`): COMPLETED gate: soft · tests 43 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-10.md

- Task 8 (`e791531`): COMPLETED gate: soft · tests 38 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-object-references/task-08.md

- Task 9 (`88c372f`): COMPLETED gate: no record -> docs/rolepod/tasks/2026-12-20-object-references/task-09.md

- Task 11 (`88c372f`): COMPLETED gate: no record -> docs/rolepod/tasks/2026-12-20-object-references/task-11.md

- Task 12 (`88c372f`): COMPLETED gate: no record -> docs/rolepod/tasks/2026-12-20-object-references/task-12.md

## Follow-ups
- ZIP export of locked object images (`zip.ts`). Parked by spec Non-goal; it needs a spec line in a later phase.
- A shared reference-subject helper / declared FK on `Asset.objectId` (spec Rejected approach C). Revisit when a third subject type appears.
- A core `storyObject.ts` stored-row zod schema (like `character.ts`) was not built. The PATCH route uses an inline zod body instead (Task 8). Add one only if a second consumer appears.
- Staleness cascade on object prompt/lock edits. Parked by spec Non-goal, matching Character.
