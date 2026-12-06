# M1 Task 5 — Next.js auth/uploads/projects API/SSE — Spec Review

## Scope
Diff file: `/Users/arkar/Documents/StoryReel/.rolepod/evidence/review/m1-task5.diff` (9 new files, ~450 lines), all read in full:
- `apps/web/package.json` — read
- `apps/web/src/app/api/auth/[...nextauth]/route.ts` — read
- `apps/web/src/app/api/projects/[id]/events/route.ts` — read
- `apps/web/src/app/api/projects/[id]/references/route.ts` — read
- `apps/web/src/app/api/projects/[id]/story/generate/route.ts` — read
- `apps/web/src/app/api/projects/route.test.ts` — read
- `apps/web/src/app/api/projects/route.ts` — read
- `apps/web/src/auth.ts` — read
- `apps/web/src/lib/queueClient.ts` — read
- `apps/web/src/lib/s3.ts` — read
- `apps/web/tsconfig.json` — read

**Snapshot H1 (immutable):** `6aefde25fdb8e8efd6e34aa2fc56722f8bff1b8c`

Also read: `packages/db/prisma/schema.prisma` (User/Project models), `docs/rolepod/plans/2026-12-06-m1-foundation.md` Follow-ups section, `docs/STATUS.md`, and grepped for `MOCK_PROVIDERS`/`NODE_ENV`/`middleware.ts` repo-wide to verify the two known-gap questions.

## Read
Traced all 4 route behaviors against ARCHITECTURE.md §11: `POST /api/projects` (create, 401/400/201, persists via `prisma.project.create`), `POST /api/projects/:id/references` (401/404/400/200, presigned PUT scoped to `projects/{id}/refs/{uuid}-{filename}`), `POST /api/projects/:id/story/generate` (already-flagged path-segment deviation; 401/404, idempotent via sha256 key, enqueues `story` queue, 202), `GET /api/projects/:id/events` (SSE, 401/404, subscribes to `project:{id}:events`, documents the deferred Last-Event-ID replay — already-flagged). The integration test exercises the full create → enqueue → real worker → JobEvent → SSE loop end-to-end, matching the acceptance criterion.

## Risk surfaces touched
Auth.js session handling (`apps/web/src/auth.ts`) — reviewed in full.

## Findings
- `apps/web/src/auth.ts:517-533` — MAJOR (confirming known gap #1, severity note) — The Credentials provider is registered unconditionally with no `MOCK_PROVIDERS`/`NODE_ENV` gate anywhere in this diff, and repo-wide grep found no `middleware.ts` or other gate restricting it. `authorize()` returns a full session (with role) for any email matching an existing `User` row, no password or secret check at all. This is reachable in a real deploy exactly as committed — nothing in the diff or the surrounding app prevents it. The plan's Follow-ups entry (`docs/rolepod/plans/2026-12-06-m1-foundation.md:183`) says this "must not reach a real deploy," which correctly implies no gate exists yet — so this is accurately (if implicitly) tracked, not under-stated, but worth being explicit: there is zero enforcement today, so if this app is deployed before a later task adds real verification, any known email authenticates. No rate limiting found on the `authorize()` path either, but the error path returns the same generic NextAuth credentials-error for both "no such user" and no email, so there's no stronger email-enumeration oracle than the login attempt itself.
- `apps/web/src/app/api/projects/[id]/references/route.ts:150-171`, `.../story/generate/route.ts:197-232`, `.../events/route.ts:77-93` — MAJOR (confirming known gap #2, severity note) — Traced all three routes: each checks only `session?.user?.id` truthiness, then `prisma.project.findUnique({ where: { id: projectId } })` with no `project.userId === session.user.id` check anywhere. This is a genuine IDOR as the plan's Follow-ups already states (`docs/rolepod/plans/2026-12-06-m1-foundation.md:184`): any authenticated user can read SSE events for, upload references into, or trigger story generation on any other user's project by id. Mitigating factor confirmed: `Project.id` is a server-generated `randomUUID()` (`apps/web/src/app/api/projects/route.ts:485`, schema `@id` on a `String` column, not a sequential int), so ids cannot be incremented/enumerated — an attacker needs to already know or obtain a specific project's UUID (e.g., via a leaked URL, shared link, logs, or a compromised low-privilege account). This reduces blast radius from "scan the whole table" to "exploit any id you learn," but does not eliminate the IDOR — the tracked description ("any authenticated user can currently act on any other user's project by id") is accurate and not understated.

## Questions
None.

## Follow-ups
None beyond the two already tracked in the plan (confirmed above, not re-opened here).

## Tests reviewed
`route.test.ts` is a real integration test against live Postgres + Redis + the real Task 4 worker (not mocked), covering: 401 unauthenticated, project creation persisted with correct `userId`/`status`, a references presign with correct key scoping, and the full enqueue → worker → JobEvent → SSE round trip with a real `projectEventsChannel` match. This satisfies the acceptance criterion (create → enqueue → worker processes → event visible). Mock boundary is narrow and honest (only `auth()` is mocked); concurrency/timing is handled with polling loops and a bounded deadline, not a fixed sleep assumption.

## Recommendation
APPROVED-WITH-NITS — all four spec'd routes match ARCHITECTURE.md §11 (including the already-known, already-flagged `story/generate` path-segment deviation), the end-to-end test satisfies Done-when, and the two known gaps (auth dev-stub, missing ownership check) are accurately described in the plan's Follow-ups — confirmed as a real, currently-live IDOR with UUID-id mitigation (not full protection), and a currently-ungated auth stub with no deploy-time safeguard — neither worse than tracked, both out of this task's scope.
