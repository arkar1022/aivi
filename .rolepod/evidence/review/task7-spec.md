# M1 Task 7 — Seed script, end-to-end smoke, docs/STATUS.md — Spec Review

## Scope
Diff: `.rolepod/evidence/review/m1-task7.diff`, H1 `80356546058536047e4950a33cd8ad4c337efb99`.
Files, all read: `README.md` (new), `apps/web/src/app/layout.tsx` (new), `apps/worker/package.json` (dev script added), `apps/worker/src/index.ts` (one-line fix), `docs/STATUS.md` (new), `package.json` (seed/smoke:m1 scripts), `scripts/seed.ts` (new), `scripts/smoke-m1.ts` (new).
Cross-referenced against live repo code (not just the diff) to verify STATUS.md's claims: `apps/web/src/auth.ts`, `apps/worker/src/processors/mockStoryPlan.ts`, `packages/core/src/providers/mock/mockLLMProvider.ts`, the `references` and `story/generate` API routes, and confirmed `apps/web/src/lib/credentialSeed.ts` / `apps/web/src/app/admin/credentials/page.tsx` exist.

## Read
- Not re-verifying PASS (per brief); judged the two bugfixes and the Task 7 artifacts on spec grounds.
- `layout.tsx`: 14-line passthrough, `<html><body>{children}</body></html>`, no styling/state/unrelated UI. Matches the Next.js App Router requirement exactly; comment correctly scopes it as unowned-by-any-prior-task.
- `index.ts` fix: read `mockLLMProvider.ts` — confirmed its documented fallback path (`req.zod.safeParse({})` when `resultQueue` is empty) does fail against `placeholderResultSchema = z.object({ title: z.string() })`, throwing `OUTPUT_INVALID` exactly as the comment claims. The fix calls `llm.queueResult({ title: "Placeholder story" })` immediately before `processMockStoryPlan`'s `llm.json(...)` call in the same job callback (consumed via `.shift()` in the same call) — no cross-job leakage, no bypass of `req.zod.safeParse(queued)` (the fixture still passes through real validation). The schema under validation is M1's explicit placeholder (`{title: string}`), not ARCHITECTURE.md §4.1's real STORY_PLAN contract, so this cannot mask a real-schema validation failure — there is no real schema yet. STATUS.md itself states M2 replaces this placeholder with the real schema + repair pass, so the scope boundary is both correct and documented.
- `scripts/seed.ts`, `scripts/smoke-m1.ts`: idempotent upsert by email, real Auth.js CSRF+credentials HTTP flow, JobEvent polling with a 20s timeout and explicit FAILED branch — matches README's/STATUS.md's description of what it does.
- `docs/STATUS.md`: spot-checked three claims against the current repo rather than the diff alone:
  - Auth stub: `apps/web/src/auth.ts` authorizes by `email` only, no password field — matches.
  - IDOR gap: both `references/route.ts` and `story/generate/route.ts` check only `session?.user?.id`, never `project.userId === session.user.id` — matches the claim verbatim.
  - Task 6 admin credentials: `credentialSeed.ts` and `admin/credentials/page.tsx` exist as claimed.
  No claim found that overstates what exists (e.g., admin page correctly called "read-only", no add/edit UI claimed).

## Risk surfaces touched
Auth flow (smoke script only, read-only HTTP calls against a running stack); worker job processing (one-line fixture seed). No data migration, no new persisted model.

## Findings
None at BLOCKER/MAJOR. 

- `scripts/smoke-m1.ts:530` — MINOR — spec — cookie-presence check only tests for `authjs.session-token`/`__Secure-authjs.session-token`, which is brittle to an Auth.js cookie-name change across versions — impact: a future Auth.js bump silently breaks the smoke script's error message (still fails loudly via the downstream 401, so no false PASS) — fix direction: also assert on a successful downstream API call rather than cookie name matching, or note the Auth.js version pin.

## Questions
None.

## Follow-ups
None opened by this diff; the "Known gaps" section in `docs/STATUS.md` itself already catalogs pre-existing issues (IDOR, auth stub, no reconnect replay, etc.) traced back to the plan's Follow-ups section rather than invented — appropriate placement, not a finding against this diff.

## Tests reviewed
No new automated tests in this diff (seed/smoke are manual-invocation scripts per the plan's acceptance criterion: "prints PASS against a real running dev stack" — a real stack is out of unit-test scope, and the brief says not to re-verify PASS). No test was loosened or deleted.

## Recommendation
APPROVED — nothing open above MINOR; the two cross-task bugfixes are each minimal, correctly scoped to M1's mock placeholder, and do not mask any real-schema validation (none exists yet); `docs/STATUS.md`'s claims checked out against the live code for every claim spot-checked.
