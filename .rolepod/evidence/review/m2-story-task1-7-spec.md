# M2 Story (Tasks 1-7) — Spec Review

## Scope
Diff read in full (4642 lines, 40 files). Spec read directly from
`/Users/arkar/Documents/AIViWork/Instructions/references/ARCHITECTURE.md` (§4.1, §4.3, §5, §6.1, §11, §13, §15)
and `AGENT_PROMPTS.md` (§2, §3). Plan read in full:
`docs/rolepod/plans/2026-12-07-m2-story.md`.
Read closely: `storyPlan.ts`, `sceneScript.ts`, `packages/core/src/schemas/storyPlan.ts`,
`packages/core/src/schemas/sceneBatch.ts`, `packages/core/src/pricing/pricing.ts`,
all new/changed API routes, `SceneBoard.tsx`, `prisma/schema.prisma` (Scene/Character sections).
Skipped — reason: `StoryReview.tsx`, `NewProjectForm.tsx`, test files beyond spot-checking their
assertions (UI/standards concerns, not spec-bearing; already covered indirectly via the routes they call).

**Snapshot H1 (immutable):** tree `0fbd2e94f188f3e5d2b7f63175871becc7e3c80e`, diff hash `6bcb694ec867d3684354c4fec247b31aeecf6cfc`.

## Read
- `storyPlan.ts`'s system prompt (lines 60-99) checked word-for-word against AGENT_PROMPTS §2: verbatim transcription, rules 1-11 and QUALITY BAR intact.
- `sceneScript.ts`'s system prompt (lines 68-99) checked word-for-word against AGENT_PROMPTS §3: verbatim, rules 1-8 intact — the previously-flagged paraphrase bug (per the plan's Task 3 "Changes during build" note) is fixed; no second paraphrase found.
- `storyPlan.ts` (Zod `.superRefine`): characters.length ≤ 10 ✓, slug regex `^c([1-9]|10)$` ✓ + uniqueness ✓, acts contiguous 1..scene_count ✓, `reference_image_ids` existence ✓, empty `image_prompt`/`visual_anchor`/`style_block` ✓ — all match AGENT_PROMPTS §2's "Server-side checks" sentence.
- `sceneBatch.ts` (Zod `.superRefine`): indices exactly `from..to` ✓, `duration_sec` in (0,5] ✓, character slugs exist in the supplied set ✓ — matches AGENT_PROMPTS §3's "Server checks" sentence. VO budget is checked separately in `sceneScript.ts` (`countBurmeseSyllables` vs `VO_MAX_UNITS_PER_SCENE`), correctly as a flag (JobEvent `VO_BUDGET_EXCEEDED`), not a reject — matches §3's "overruns ... flagged."
- `pricing.ts`: formula `estimate = Σ(scene_count × unit prices) + characters × image price` and `time = ceil(scenes/slots) × avg_clip_time + image phase` both match §13 literally. Traced the worked example (12 scenes, 2 characters): cost = 12×(0.07+0.075) + 2×0.07 + 0.03 = $1.88 (inside §13's $1.5-2.5/min); time = ceil(12/4)×60 + 12×20 = 180+240 = 420s = 7 min (inside §13's "5-10 minutes").
- API surface: confirmed `scenes/generate`, `scenes/[sid]`, `characters/[cid]`, `[id]` GET/PATCH, `estimate` match §11's intent; the colon→slash rename matches the pre-existing M1 convention (`story/generate` already exists from M1, not introduced here).

## Risk surfaces touched
None (per plan's own "High-risk surfaces touched: None" — confirmed: every new route reuses `requireProjectOwner`; no auth/credential/secret code touched).

## Findings
- `apps/worker/src/processors/sceneScript.ts` (whole file, esp. lines 329-376) / `packages/core/src/schemas/sceneBatch.ts:54-97` — MAJOR — spec — ARCHITECTURE.md §4.3's own Validation bullet requires "durations sum ≈ target (±5%)" in addition to per-scene `duration_sec` bounds, VO budget and character-id checks. `buildSceneBatchSchema` checks only per-scene `duration_sec ∈ (0,5]`; nothing anywhere in `sceneScript.ts` sums `durationSec` across a project's scenes and compares it to `targetSeconds`. — Impact: a real (non-mock) LLM response where every individual scene is ≤5s but the total materially over/undershoots `targetSeconds` (e.g. several scenes at 2s each) passes validation silently; the spec's intended guard against a story that runs noticeably long/short than requested never fires. Not purely academic even under `MOCK_PROVIDERS=true`: the fixture always emits `duration_sec = SCENE_SECONDS` for every scene and `scene_count = ceil(targetSeconds/5)`, so for a target like 47s, `sceneCount = 10`, total = 50s — a 6.4% overrun of 47×1.05=49.35s that nothing flags even in the current mock path. This gap is not in the plan's "Follow-ups" list. — Fix direction: add a `.superRefine` check (either in `sceneBatch.ts`, parameterized with `targetSeconds`, or in `sceneScript.ts` after all chunks are persisted) comparing `Σ durationSec` to `targetSeconds ± 5%`, emitting a JobEvent warning the same way the VO-budget overrun does.

- `apps/web/src/app/projects/[id]/scenes/approve/route.ts`, `apps/web/src/app/projects/[id]/story/approve/route.ts` — MINOR — spec — ARCHITECTURE.md §11's API surface lists every project mutation under `/api/projects/:id/...`; these two "approve" actions are the only M2 mutations placed outside the `/api` tree (`/projects/:id/scenes/approve`, `/projects/:id/story/approve`), each re-implementing its own `auth()` + `requireProjectOwner` check rather than living beside the rest of the REST surface. — Impact: currently harmless (no `/api`-scoped middleware exists yet to bypass), but it is an undocumented API-surface deviation from §11 not listed in the plan's Follow-ups, and the next engineer adding `/api`-wide concerns (rate limiting, logging, CSRF) will silently miss these two routes. — Fix direction: move both under `/api/projects/:id/story/approve` and `/api/projects/:id/scenes/approve` (or fold "approve" into the existing versioned `PATCH /api/projects/:id` by allowing a `status` transition there), or explicitly record the current placement as an accepted Follow-up.

## Questions
None.

## Follow-ups
None beyond what the plan already tracks (verified against the plan's own Follow-ups section; no tracked gap found worse/more exploitable than described).

## Tests reviewed
Route/processor integration tests (`storyPlan.test.ts`, `sceneScript.test.ts`, `route.test.ts` additions) assert against the real `storyPlanSchema`/`sceneBatchSchema` (not a separate test-only shape), covering RUNNING/SUCCEEDED/FAILED JobEvent sequences, chunk continuity (85s → 17 scenes, 15+2), idempotency, and cross-user 404-not-403 — assertions are specific (exact body fields, exact status codes), not just "response ok." No test exercises a total-duration overrun scenario, consistent with the missing validation above.

## Recommendation
APPROVED-WITH-NITS — one MAJOR (missing §4.3 aggregate-duration validation, narrow reach today since `MOCK_PROVIDERS=true` masks most cases, no data loss or security exposure) and one MINOR (API-surface placement of the two approve routes); nothing BLOCKER-level found across the 7 tasks.
