# M1 Task 2 — Infra (docker-compose + worker Dockerfile) Review — Standards Lens

## Scope
All four changed files read in full:
- `.dockerignore` — read
- `.env.example` — read
- `infra/docker-compose.yml` — read
- `infra/worker.Dockerfile` — read

**Snapshot H1 (immutable):** `64103d0139386df3960bad69455a050156bc9fa6`, diff file `.rolepod/evidence/review/m1-task2.diff`.

## Read
Verified two factual claims embedded in the diff rather than trusting the authors' comments:
- `docker compose config` (run against the repo's `infra/docker-compose.yml`) parses cleanly; the folded `>` block-style `entrypoint` in `minio-create-bucket` collapses to a single valid shell command (`until curl ...; do sleep 2; done && aws ... || true`).
- Ran `amazon/aws-cli:2.17.0` locally: it ships both `/usr/bin/curl` and `/usr/local/bin/aws`, so the job's self-polling health check is not a dead end (the comment's claim that Chainguard's `minio` image lacks probing tools is a separate, correctly-scoped statement about the `minio` service, not this job's image).

Traced the one-shot bucket job for idempotency: `aws ... s3 mb s3://storyreel || true` swallows the "bucket already exists" failure on every repeat `docker compose up`; `restart: "no"` keeps it from looping. Confirmed idempotent.

Traced Dockerfile layer order: apt-get (ffmpeg/fontconfig/fonts-noto-core) installed and `apt-get lists` cleaned before `COPY . .`, so the expensive, rarely-changing layer caches ahead of the frequently-changing source copy — correct ordering for a dev-stage image. Image has no package-manager install step (pnpm/npm) yet since `apps/worker` doesn't exist; this is explicitly deferred to Task 4/7 per the file's own header comment, so it's not a gap in this diff.

## Risk surfaces touched
Local dev credentials (postgres/minio), none reaching a prod path in this diff.

## Findings
- `infra/docker-compose.yml:61-63,102-103,123-124` — MINOR — standards — `storyreel`/`storyreel`/`storyreel123` are hardcoded directly as literal values (not `${VAR:-default}` indirection), repeated three times across `postgres`, `minio`, and `minio-create-bucket` — the repetition is a small data clump, and the lack of indirection means promoting any of this stack past local dev requires editing the compose file itself rather than an env/secret override — fix direction: parameterize as `${POSTGRES_PASSWORD:-storyreel}` etc. so overriding for a shared/staging environment needs no file edit. Not a blocker: the file is explicitly commented "Local dev stack," ports are only published to localhost, and the credentials are the conventional throwaway Postgres/MinIO dev defaults (not suggestive of leaking into a real secret), so this reads as a deliberate dev placeholder, not a prod-leak risk.
- `infra/docker-compose.yml` (whole file) — MINOR — standards — no resource limits (`deploy.resources` / `mem_limit`) on any service — acceptable gap for an M1 local dev stack, flagged per brief instruction rather than as a blocker.

No duplicated-code, feature-envy, or other code-smell findings apply — these are declarative config/Dockerfile changes, not application logic.

## Questions
None.

## Follow-ups
None — no pre-existing issues on these paths; `infra/` is new in this diff.

## Tests reviewed
N/A — no test files in this diff (infra-only task).

## Recommendation
APPROVED-WITH-NITS — only MINOR items (credential indirection, no resource limits) remain; both are reasonable for an M1 dev stack and clearly flagged as such in-file.
