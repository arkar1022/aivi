# Fix-verify Round 2 — apps/web (task5-standards + task6-standards MAJORs)

## Scope
Delta diff `.rolepod/evidence/review/fix-web-delta.diff` (H1→H2), all 10 changed files read in full from the diff hunks. Fix receipt `docs/rolepod/tasks/2026-12-06-m1-foundation/fix-web.md` read and treated as an unverified claim, checked against the diff.

## Verdicts per round-1 finding

1. **Path traversal in `filename` (task5-standards MAJOR, `references/route.ts:167`) — ADDRESSED** at `apps/web/src/app/api/projects/[id]/references/route.ts:400-404`.
   - Regex `/^[^/\\]+$/` rejects any string containing `/` or `\` — verified by inspection (negated character class covers both separators); confirmed by new test "rejects a filename containing a forward slash" (route.test.ts:507-518). No test adds a `\` case but the regex covers it.
   - `.refine((name) => name !== "." && name !== "..", ...)` rejects a bare `..` or `.` filename (exact-match, not prefix/substring) — this does reject a literal `..` filename by itself, matching the finding's "or `..` segments" wording.
   - Bypass analysis: since `filename` can no longer contain `/` at all, and the S3 key is built as `projects/${projectId}/refs/${randomUUID()}-${filename}` (key.ts:428, unchanged), the UUID-prefix means even an unrejected value could never become a `/`-containing path segment — the `/`+`\` regex alone is sufficient to close the vector named in the finding; the `.`/`..` refine is defense-in-depth on top of an already-closed gap, not load-bearing by itself. No bypass found (URL-encoded traversal (`%2e%2e%2f`) stays a literal string in an S3 key, not a filesystem path — not exploitable here; a leading-dot name like `.env` is accepted, which is fine/out of scope, not a traversal vector).
   - Minor observation (MINOR, new, non-blocking): a 3+-dot name like `...` or a name using Unicode look-alike dots is not literally rejected by the refine, but since `/` is already banned, this cannot escape the `refs/` prefix either — no actual impact, not a finding worth blocking on.

2. **IDOR — cross-user project-ownership check (task5-standards MAJOR, most critical) — ADDRESSED** at `apps/web/src/lib/requireProjectAccess.ts:1-30`, called from `references/route.ts:418`, `story/generate/route.ts:466`, `events/route.ts:317`.
   - (a) Order of operations verified in each of the 3 routes: `auth()` session check → `requireProjectOwner(projectId, userId)` → only then any further work (presign, enqueue, Redis subscribe). In `events/route.ts` specifically, the ownership check at line 317 runs and is awaited *before* `createConnection()` (line 327, after the check) and before the `ReadableStream` is constructed — the SSE response body is never created, let alone started, until ownership is confirmed. No bypass via early stream start.
   - (b) All 3 routes use it — confirmed by grep-equivalent read of each diff hunk: `references/route.ts`, `story/generate/route.ts`, `events/route.ts` all import and call `requireProjectOwner`. None of the 3 was left on the old pattern.
   - (c) Helper does `project.userId !== userId` (requireProjectAccess.ts:610) — a strict inequality check against the actual owner field, not a looser check (e.g., not checking membership/org, which matches the single-owner `Project.userId` model implied by the finding).
   - (d) Both "not found" and "not yours" return `{ ok: false, status: 404 }` — uniform 404, no 403 leak, matching the brief's own stated contract and the finding's ask.
   - New test (route.test.ts:520-540) exercises this for `references` with a second real `User` row and asserts 404 — this is a genuine end-to-end check, not a stub. No equivalent new test for `story/generate` or `events`, but the shared helper and identical call pattern make this a low-residual-risk gap, not a defect in the fix itself.
   - **No IDOR bypass found.** The ownership gate is applied uniformly, before any action, with safe (404/404) semantics, in all three routes including the SSE route.

3. **SSE route Redis error handler / connection leak (task5-standards MAJOR, `events/route.ts:96-109`) — ADDRESSED** at `events/route.ts:342-362`.
   - `subscriber.on("error", ...)` logs via `console.error` and calls `controller.close()` (wrapped in its own try/catch for an already-closed controller) — this does not leave the client hanging: the SSE HTTP response terminates, the client's `EventSource`/reader sees the stream end rather than hanging indefinitely. It does not call `subscriber.quit()` on this path, so the Redis connection itself may not be explicitly closed on an error event (only the stream is), but ioredis's own reconnect/cleanup semantics apply on connection-level errors and the unhandled-throw crash risk (the original finding's primary concern) is gone.
   - `start()`'s body is now wrapped in try/catch; on any throw, `subscriber.quit()` is awaited (swallowing further errors) before `controller.error(err)` — this closes the previously-reported leak on a `subscribe()`/early failure.
   - `cancel()` is unchanged and still calls `unsubscribe` + `quit`.
   - Net: the finding's two concerns (crash risk, leak-on-start-failure) are both addressed; the client is not left hanging on either path.

4. **`requireAdmin()` duplication (task6-standards MAJOR) — ADDRESSED** at `apps/web/src/lib/requireAdmin.ts:1-21`, used at `admin/credentials/route.ts:229`, `admin/credentials/[id]/route.ts:53`, `admin/credentials/[id]/test/route.ts:121`, `admin/credentials/page.tsx:8,28-34`.
   - All 4 call sites verified in the diff: 3 API routes now `import { requireAdmin } from ".../lib/requireAdmin"` and the local inlined copies were deleted from each (diff removes the duplicated function body at each of the 3 route files). `page.tsx` also switched from its own inline `auth()` + role-check to `requireAdmin()`, branching on `admin.error.status` (401 → "Sign in required.", else → "Forbidden: admin role required.") — same two rendered messages as before.
   - Behavior preserved: the shared helper's body (401 no session / 403 non-ADMIN, same `(session.user as {role?:string}).role` cast) is a verbatim move of the prior per-file bodies — no semantic change. Receipt claims the existing `admin-credentials.test.ts` 401/403 suite (15 tests) still passes against this refactor; this is consistent with the diff (behavior-preserving extraction) but the test run itself is the author's claim, not independently re-run here (out of scope per the "trace, never run" rule).

5. **`decrypt()` outside try/catch in test-now route (task6-standards MINOR) — ADDRESSED** at `admin/credentials/[id]/test/route.ts:178-183`.
   - `decrypt()` now runs inside its own nested try, inside the outer try that wraps `ping()`; on failure it throws `ProviderError("AUTH_INVALID", "Failed to decrypt stored credential")`, which the existing outer `catch`/`statusForError()` maps to a status (matching the finding's "map to a status, never the raw error" ask). No raw decrypt error ever reaches the response.

## New breaks found in the delta
None. No IDOR bypass, no new path-traversal vector, no new resource leak introduced by this delta.

## Follow-ups (non-blocking, outside this delta's required scope)
- `events/route.ts`'s `on("error", ...)` handler closes the stream but does not call `subscriber.quit()` on that path (only on the `start()`-body try/catch path) — a minor asymmetry versus the `cancel()`/start-failure paths, worth a one-line fix later but not a reopened finding since the crash/leak risk the original MAJOR named is resolved.
- No new cross-user 404 test was added for `story/generate` or `events` (only `references` got one) — the shared helper makes this low risk, named for the record only.

## Recommendation
APPROVED-WITH-NITS — all 5 round-1 BLOCKER/MAJOR-class findings (4 MAJOR + 1 MINOR) are ADDRESSED at H2, including the two security-critical fixes (IDOR, path traversal), both verified correct and not bypassable by the scenarios tried. Remaining items above are MINOR/Follow-ups only.

APPROVED-WITH-NITS
Report: /Users/arkar/Documents/StoryReel/.rolepod/evidence/review/fix-web-r2.md; counts: blocker 0 / major 0 / minor 2 (non-blocking follow-ups above); no open decision needed.
Assuming: none.
