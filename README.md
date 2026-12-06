# StoryReel

StoryReel turns a short brief into a narrated video: a user describes a
story (genre, audience, target length, visual style), and the pipeline
generates a story plan, character and scene images, voice-over, and a
rendered video with subtitles — in Burmese by default
(`my-MM-NilarNeural`). See
`/Users/arkar/Documents/AIViWork/Instructions/references/ARCHITECTURE.md`
for the full design.

This repository is currently at **Milestone 1 (Foundation)**: the
monorepo scaffold, DB schema, auth, S3 uploads, BullMQ worker skeleton,
SSE, provider interfaces + credential pool, and an admin credentials UI —
all running end to end against **mock** providers. See `docs/STATUS.md`
for the full what-works / what's-mocked / known-gaps breakdown.

## Prerequisites

- Node.js >= 20
- pnpm 9 (`packageManager` pins `pnpm@9.13.2`)
- Docker (for the local Postgres/Redis/MinIO data stores)

## Local dev

Data stores (Postgres, Redis, MinIO) run in Docker; `apps/web` and
`apps/worker` run directly via `pnpm dev` in separate terminals — they are
**not** containerized for local dev. (`infra/worker.Dockerfile`, which
installs ffmpeg + Noto Sans Myanmar, exists for later prod/CI parity
only.)

```bash
# 1. Start the data stores only (minio-create-bucket is a one-shot job
#    that creates the "storyreel" bucket -- without it, any real S3
#    upload/putObject fails with "bucket does not exist")
docker compose -f infra/docker-compose.yml up -d postgres redis minio minio-create-bucket

# 2. Install dependencies
pnpm install

# 3. Create your local env file(s) from the template
cp .env.example .env
# Fill in: MOCK_PROVIDERS=true, DATABASE_URL, REDIS_URL, MASTER_KEY (32-byte
# base64), AUTH_SECRET, AUTH_URL, S3_*. apps/web and apps/worker each load
# their own .env relative to their own working directory, so copy the same
# values into apps/web/.env and apps/worker/.env too.

# 4. Seed a test admin user, a test normal user, and mock provider credentials
pnpm run seed

# 5. Run the apps (separate terminals)
pnpm --filter @storyreel/web dev
pnpm --filter @storyreel/worker dev   # or, until apps/worker gets a dev
                                       # script (see docs/STATUS.md "Known
                                       # gaps"): cd apps/worker && npx tsx src/index.ts

# 6. Prove the whole M1 slice runs end to end on mocks
pnpm run smoke:m1
```

`pnpm run smoke:m1` signs in as the seeded test user through the real
Auth.js credentials flow, creates a project, enqueues a STORY_PLAN job,
and polls for a `SUCCEEDED` `JobEvent`, printing `PASS`/`FAIL`.

### URLs

- Web app: http://localhost:3000
- MinIO console: http://localhost:9001 (`storyreel` / `storyreel123`)

### Port note

Postgres is mapped to host port **5434**, not the default 5432 — a native
(non-Docker) Postgres on this dev machine already owns 5432, and another
project's container owns 5433. Redis (6379) and MinIO (9000/9001) use
their defaults.

## Running tests

```bash
pnpm --filter @storyreel/core test
pnpm --filter @storyreel/worker test   # needs postgres + redis up
pnpm --filter @storyreel/web test      # needs postgres + redis + minio up
```

See `docs/STATUS.md` for what each milestone delivers, what's mocked, and
the known gaps carried forward from M1.
