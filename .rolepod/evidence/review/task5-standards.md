# M1 Task 5 Review — Standards Lens

## Scope
All files in the diff — read in full:
- `apps/web/package.json` — read
- `apps/web/tsconfig.json` — read
- `apps/web/src/auth.ts` — read
- `apps/web/src/lib/s3.ts` — read
- `apps/web/src/lib/queueClient.ts` — read
- `apps/web/src/app/api/auth/[...nextauth]/route.ts` — read
- `apps/web/src/app/api/projects/route.ts` — read
- `apps/web/src/app/api/projects/[id]/references/route.ts` — read
- `apps/web/src/app/api/projects/[id]/story/generate/route.ts` — read
- `apps/web/src/app/api/projects/[id]/events/route.ts` — read
- `apps/web/src/app/api/projects/route.test.ts` — read

No CLAUDE.md / AGENTS.md / CONTRIBUTING / lint config found in the repo root to cite rule lines against; judged on the diff's own internal consistency and general JS/TS standards (naming, duplication, resource handling, error handling).

**Snapshot H1 (immutable):** `6aefde25fdb8e8efd6e34aa2fc56722f8bff1b8c`, diff hash confirmed by `git hash-object --stdin < m1-task5.diff` = same value.

## Read
Traced: AUTH_SECRET handling (none found hardcoded or logged — NextAuth v5 reads it implicitly from env, never referenced directly in `auth.ts`); S3 key construction in `references/route.ts` → `presignPutUrl`; SSE stream lifecycle in `events/route.ts` (`start`/`cancel`); the four route bodies' validation paths; `auth.ts` JWT/session callbacks.

## Risk surfaces touched
Auth.js session handling (`apps/web/src/auth.ts`, JWT strategy, role propagation) — HIGH-RISK per brief.

## Findings

- `apps/web/src/app/api/projects/[id]/references/route.ts:167` — MAJOR — standards/security (cross-domain) — `filename` is accepted as `z.string().min(1)` with no character/path check and interpolated directly after a UUID into the S3 key (`projects/${projectId}/refs/${randomUUID()}-${parsed.data.filename}`); a value like `../../other-id/refs/x` or one containing `/` segments is not rejected — impact depends on the S3 backend (AWS S3 treats keys as opaque strings, so true traversal is unlikely there, but the stack targets MinIO locally per `s3.ts`'s comment, and some S3-compatible/disk-backed implementations map keys to filesystem paths, where embedded `/` and `..` can place or overwrite objects outside `projects/{id}/refs/`) — fix: reject/strip path separators and `.` segments from `filename` in the schema (e.g. `.regex(/^[^/\\]+$/)`) before building the key.

- `apps/web/src/app/api/projects/[id]/events/route.ts:96-109` — MAJOR — standards — the `subscriber` IORedis connection created in `start()` has no `.on("error", ...)` handler; ioredis's default behavior on an unhandled `error` event is to throw, and a connection failure (Redis restart, network blip) will crash the Node process hosting the route, not just this one request — also, `cancel()` is the only cleanup path: if `subscriber.subscribe(channel)` or anything else in `start()` throws, the stream errors out but `subscriber.quit()` is never called, leaking the Redis connection — fix: register an `.on("error", ...)` handler (log and close/ignore) and wrap `start()`'s body in a `try/catch` that calls `subscriber.quit()` on failure before re-throwing or erroring the controller.

- `apps/web/src/app/api/projects/[id]/references/route.ts:157`, `apps/web/src/app/api/projects/[id]/story/generate/route.ts:204`, `apps/web/src/app/api/projects/[id]/events/route.ts:87` — MAJOR — standards/security (cross-domain) — all three routes check only `session?.user?.id` is present and that the project row exists (`prisma.project.findUnique({ where: { id: projectId } })`), never that `project.userId === session.user.id`; any authenticated user can presign uploads into, enqueue jobs for, and subscribe to the event stream of any other user's project — same unauthorized-access pattern repeated identically in 3 files (projects/[id]/references, projects/[id]/story/generate, projects/[id]/events) is a Shotgun Surgery / un-centralized authorization rule, and functionally is an authorization gap — fix: a shared `requireProjectAccess(projectId, userId)` helper used by all three, checked before any action.

- `apps/web/src/lib/queueClient.ts:567` and `apps/web/src/app/api/projects/[id]/events/route.ts:96` — MINOR — standards — `createConnection` is duplicated verbatim in concept between `apps/web/src/lib/queueClient.ts` and `apps/worker/src/queues.ts` (acknowledged in the file's own comment as a deliberate consequence of the Files-allowed split); flagged here only as a Follow-up since it's explained and scoped, not a defect introduced carelessly.

- `apps/web/src/auth.ts:537,545` — MINOR — standards — `role` is read via an inline cast `(user as { role?: string }).role` / `(session.user as { role?: string }).role` in two places instead of one shared `next-auth.d.ts` module augmentation declaring `role` on `Session["user"]`/`User`/`JWT`; harmless today but will keep needing a fresh cast at every new call site that reads `session.user.role`.

## Questions
- `apps/web/src/auth.ts:525-531` — `authorize()` only looks the user up by email with no password/credential check — the comment calls this a deliberate M1 stub; confirming this is intentionally out of scope (not silently shipped) rather than a missed requirement, since it means any email that exists in the `User` table authenticates without a secret.

## Follow-ups
- `apps/web/src/lib/queueClient.ts:567` — standards — connection-creation code duplicated with `apps/worker/src/queues.ts` by design per the Files-allowed split; acceptable as-is, named for awareness if a shared package is added later.

## Tests reviewed
`apps/web/src/app/api/projects/route.test.ts` is an integration test against live Postgres/Redis/a real worker, not a unit test gated by lint/mocks for SSE/auth edge cases. It covers: 401 unauthenticated, project creation persisted, references presign (and asserts the `projects/{id}/refs/` prefix, but not rejection of a traversal-style filename), and a full enqueue→worker→SSE round trip. It does not cover: SSE client-disconnect cleanup (no assertion that the Redis subscriber connection is actually closed after `cancel()`), cross-user authorization (no test with a second user's project), or a malicious `filename`/`mime` value. Mock boundary is `auth` only; everything else is real infra, reasonable for this layer but leaves the gaps above unexercised.

## Recommendation
REJECTED — two MAJOR findings open on changed paths: the missing path-traversal guard on `filename` in `references/route.ts:167`, and the missing per-project authorization check repeated across `references/route.ts`, `story/generate/route.ts`, and `events/route.ts`. The SSE error-handling gap (`events/route.ts:96-109`) is also MAJOR and unaddressed.
