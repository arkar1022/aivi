# M1 Task 2 — Infra (docker-compose + worker Dockerfile) Review — spec lens

## Scope
- `.dockerignore` — read
- `.env.example` — read
- `infra/docker-compose.yml` (diff version) — read
- `infra/docker-compose.yml` (current on-disk, post `8d4644f`) — read
- `infra/worker.Dockerfile` — read
**Snapshot H1 (immutable):** `64103d0139386df3960bad69455a050156bc9fa6`, diff `/Users/arkar/Documents/StoryReel/.rolepod/evidence/review/m1-task2.diff`.

## Read
Traced the ARCHITECTURE.md §1 requirement (Postgres + Redis + S3-compatible storage, worker image with ffmpeg + Noto Sans Myanmar) against both files.

- **Port deviation confirmed current:** on-disk `infra/docker-compose.yml:17` has `"5434:5432"` with an inline comment explaining the collision; matches the known-deviation note. Container port stays 5432, so internal networking (worker→postgres) is unaffected.
- **MinIO substitution:** `cgr.dev/chainguard/minio` + `amazon/aws-cli:2.17.0` replace the blocked official images. Verified against upstream sources (not pattern-matched):
  - Official `amazon/aws-cli` v2 Dockerfile (fetched from `github.com/aws/aws-cli` v2 branch) is `FROM amazonlinux:2023`, explicitly installs only `less groff findutils jq`, `ENTRYPOINT ["/usr/local/bin/aws"]`. Amazon Linux 2023 ships `curl-minimal` by default (AWS's own AL2023 docs), which provides a working `curl` binary and `/bin/sh` is present (bash-backed). So the compose file's `entrypoint: sh -c "until curl -fs ... "` override is plausible and sound, not a blind assumption.
  - `fonts-noto-core` (Debian bookworm, matches `node:20-bookworm-slim`) was verified via the Debian package file list to ship `NotoSansMyanmar-Bold.ttf` and `NotoSansMyanmar-Regular.ttf`. The `fc-list | grep -qi "Noto Sans Myanmar"` acceptance check should pass.
- Acceptance commands (`docker compose config`, image build, `ffmpeg -version`, `fc-list`) were not run — no sandbox Docker available and per review posture these are the writer's/task-owner's commands to run, not mine to re-run. Named as `RUN NEEDED` below instead of assumed.

## Risk surfaces touched
Local dev credentials (plaintext in compose), Docker build context (secrets exposure via `COPY . .`).

## Findings
- `infra/.dockerignore` (whole file) — MINOR — spec/security — `worker.Dockerfile:22` does `COPY . .` with no `.env`/`.env.local`/`.env*` entry in `.dockerignore`, so a developer's real `.env` (DB creds, `MASTER_KEY`, provider API keys per `.env.example`) would be copied into the image's build context if present at build time — impact: secret leakage into image layers if this image is ever pushed to a registry; low reach for now since the image's CMD is a placeholder and nothing pushes it yet — fix: add `.env` / `.env.*` (except `.env.example`) to `.dockerignore`. Spans spec-completeness and security; flagging once per the dual-domain rule.
- `infra/docker-compose.yml:126-130` — MINOR — spec — the bucket-create entrypoint ends `... s3 mb s3://storyreel || true`, which swallows *all* exit codes, not just "bucket already exists" — impact: a genuine failure (bad credentials, MinIO unreachable, wrong region) is silently reported as success, hiding a broken dev stack rather than failing loudly — fix: check for the specific "BucketAlreadyOwnedByYou" condition instead of blanket `|| true`, or at minimum log stderr before swallowing.
- `.env.example:28,29,35,36-39` — MINOR — spec — several lines pack multiple `KEY=` pairs separated by spaces on one line (e.g. `DATABASE_URL=            REDIS_URL=            MASTER_KEY=`) — a standard dotenv parser (dotenv, `docker compose --env-file`, etc.) reads this as a single `DATABASE_URL` value containing the rest of the line verbatim, not as separate keys — impact: copying `.env.example` to `.env` without manually reformatting produces a broken env file; low severity since the file is a human-edited template, not consumed directly — fix: one `KEY=` per line.

## Questions
- `infra/docker-compose.yml:118-120` — `minio-create-bucket` depends on `minio: condition: service_started` rather than a healthcheck; this is covered by the job's own curl-poll loop, but confirm that's the intended pattern project-wide (vs. adding an image-external healthcheck sidecar) so Task 4's worker service follows the same convention.

## Follow-ups
None (no pre-existing paths outside this diff were touched).

## Tests reviewed
None — no tests are part of this diff (infra-only task); acceptance is defined as commands, not automated tests. RUN NEEDED for the task owner: `docker compose -f infra/docker-compose.yml config`, `docker build -f infra/worker.Dockerfile -t storyreel-worker .`, then inside the built image `ffmpeg -version` and `fc-list | grep -qi "Noto Sans Myanmar"`.

## Recommendation
APPROVED-WITH-NITS — core spec requirements (Postgres/Redis/S3-compatible storage, ffmpeg + Noto Sans Myanmar, the two documented deviations) are implemented soundly; only a MAJOR on `.dockerignore` missing `.env` exclusion and two MINORs remain.
