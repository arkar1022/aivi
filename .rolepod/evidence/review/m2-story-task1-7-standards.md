# M2 Story (Tasks 1-7) — Standards Lens Review

## Scope
Diff: `.rolepod/evidence/review/m2-story-plan.diff`
**Snapshot H1 (immutable):** tree `dde3ae5`, diff hash `6bcb694ec867d3684354c4fec247b31aeecf6cfc` (confirmed via `git hash-object`).

All 40 changed files read (full diff, 4641 lines): phase-log.jsonl (metadata, skipped as non-code), all 6 new/touched API routes + tests, both new `approve` routes, both worker processors + tests, `storyPlan.ts`/`sceneBatch.ts`/`character.ts`/`scene.ts` schemas + tests, `llmJsonWithRepair.ts`, `pricing.ts`, `burmeseSyllables.ts`, `types/index.ts`, `schema.prisma`, `requireProjectAccess.ts` (unchanged, read for context), `worker/src/index.ts`, UI files (`SceneBoard.tsx`, `StoryReview.tsx`, wizard) skimmed for route-call shape only (UI/UX not this lens).

## Read
Traced each standards checklist item against the actual diff, not the plan's claims.

## Risk surfaces touched
Six new/touched API routes + two non-`/api` approve routes; two new BullMQ processors; an optimistic-lock PATCH; a Prisma transaction.

## Findings

- `packages/core/src/schemas/character.ts:8,11` — MINOR — standards — `nameEn: z.string()` and `personality: z.string()` are required/non-nullable in the Zod contract, but `schema.prisma`'s `Character.nameEn String?` / `personality String?` are nullable — a legacy or partially-seeded `Character` row (e.g., created before this milestone, or hand-seeded in a script) with `nameEn: null` would fail `characterSchema.parse()`. Currently harmless: the only production use of `characterSchema` is `.pick({ name, description, imagePrompt, visualAnchor }).partial()` in `characters/[cid]/route.ts`, which never touches `nameEn`/`personality`, so no live code path parses a full row today. Fix direction: make both fields `.nullable()` in the Zod schema to match the column, or document why the contract is intentionally stricter than storage.

- `apps/worker/src/processors/sceneScript.test.ts:~50` (new file, `const publisher = new RedisPublisher(connection.duplicate());`) — MINOR — standards — the duplicated `ioredis` connection backing `publisher` is never closed (no `.quit()`/`.disconnect()` on it, only the outer `connection.disconnect()` in `afterAll`, which doesn't close a separate duplicate socket). Same gap exists in `storyPlan.ts`'s test (inherited unchanged from M1's `mockStoryPlan.test.ts`, so not new there), but `sceneScript.test.ts` is a wholly new file repeating the same gap rather than closing it. Impact: one extra open Redis connection per test run leaks until the test process exits — the brief's own M1 "leaked-connection bugs" risk, reintroduced in new code rather than fixed. Fix direction: capture the duplicate in a variable and `.quit()`/`.disconnect()` it in the `finally`/`afterAll`, same as the `subscriber` connections already do.

- `apps/web/src/app/api/projects/[id]/route.ts:432-435` — none (verified correct) — the PATCH's `where: { id: projectId, version }` + `data: { version: { increment: 1 } }` is a single atomic Prisma `update`, not a read-then-write: a concurrent second PATCH with the same stale `version` will not match the row (already incremented) and throws `P2025`, mapped to 409. No TOCTOU window. 409 body shape `{ error: "VERSION_CONFLICT" }` is consistent with the route's own 400/401/404 shapes (`{ error: string }`), though note it omits `issues` (fine, no validation issues to report).

- `apps/worker/src/processors/storyPlan.ts:365-383` — none (verified correct) — `prisma.$transaction([project.update, character.createMany])` uses the array (sequential, atomic) form, not two independent calls — a failure in either statement rolls back both. All Zod validation (`callWithRepair`) completes before the transaction is built, so a validation failure can never leave a partial `Project.story` write; the `Character.createMany` data is derived from the same already-validated `story` object, so no risk of mismatched partial state.

- `apps/web/src/app/api/projects/[id]/characters/[cid]/route.ts:310-312` / `apps/web/src/app/api/projects/[id]/scenes/[sid]/route.ts:700-703` — none (verified correct, IDOR check held) — both nested-resource PATCH routes scope `prisma.{character,scene}.update({ where: { id, projectId } })` to both the resource id and `requireProjectOwner`'s own project id, confirmed by both route tests' "404 for a cid/sid that belongs to a different project" cases (same owner, wrong project). No regression of the M1 IDOR fix.

- `apps/worker/src/processors/storyPlan.ts` vs `sceneScript.ts` — none (verified consistent) — both share the identical RUNNING/SUCCEEDED/FAILED `safeAppendJobEvent` + independently-try/caught FAILED publish + rethrow contract; `errorCode` resolution (`ProviderError.code` vs `"UNKNOWN"`) is byte-identical between the two duplicated helpers. No behavioral divergence found (duplication itself is an accepted Follow-up per the plan, not re-flagged).

## Questions
None.

## Follow-ups
None beyond what the plan already tracks (deep-subpath `burmeseSyllables` import, `Scene.setting` denormalization gap, no migration history, `ReferenceImage` persistence gap) — none found worse than described.

## Tests reviewed
Route tests (`characters/[cid]`, `scenes/[sid]`, `projects/route.test.ts` additions) assert 401/200/404-cross-user/404-cross-project/400-validation with concrete shapes, matching the existing cross-user test convention. Worker integration tests (`storyPlan.test.ts`, `sceneScript.test.ts`) use per-file unique BullMQ queue names to avoid cross-file races (a real, previously-hit M2 problem per the plan's Task-2 build note) and assert JobEvent sequences, persisted rows, and status transitions against live Postgres/Redis. Mock boundary is `MockLLMProvider` seeded from the request's own input, validated against the same production Zod schemas — not a separate test-only shape, closing the plan's own named risk. Concurrency coverage: optimistic-lock test only exercises a sequential stale-version call, not a true concurrent race, but that's adequate given the atomic `where` clause already proven race-safe by inspection.

## Recommendation
APPROVED-WITH-NITS — one real (if pre-existing-pattern) resource-leak repetition in a new test file, and one latent Zod/Prisma nullability mismatch with no live impact; nothing blocks merge.
