# StoryReel

StoryReel turns a short brief into a narrated video: a user describes a
story (genre, audience, target length, visual style), and the pipeline
generates a story plan, character and scene images, voice-over, and a
rendered video with subtitles — in Burmese by default
(`my-MM-NilarNeural`). See
`/Users/arkar/Documents/AIViWork/Instructions/references/ARCHITECTURE.md`
for the full design.

The pipeline uses real OpenAI story planning, scene scripting, image
generation, and moderation when `MOCK_PROVIDERS=false`. Burmese voiceover
uses Edge TTS unless Azure credentials are configured. Video generation
uses the configured provider pool and falls back to pan/zoom clips if all
video providers fail. `docs/STATUS.md` tracks current implementation and
known gaps.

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
# Fill in: MOCK_PROVIDERS=false, DATABASE_URL, REDIS_URL=redis://localhost:6379/1, MASTER_KEY (32-byte
# base64), AUTH_SECRET, AUTH_URL, S3_*. apps/web and apps/worker each load
# their own .env relative to their own working directory, so copy the same
# values into apps/web/.env and apps/worker/.env too. For live images, set
# OPENAI_API_KEY in both apps/web/.env and apps/worker/.env. The image key
# seed command imports it into the encrypted provider pool; keep MASTER_KEY
# the same in both files so the worker can decrypt it. OPENAI_MODEL defaults
# to gpt-5.4-mini for general text work; Burmese scene scripts use the more
# capable gpt-6.2-astra by default (override with OPENAI_SCENE_SCRIPT_MODEL).
# Scene and character images default to gpt-image-2.5-flare at low quality.

# 4. Apply the DB schema, then seed local users and real provider credentials
set -a
. apps/web/.env
set +a
pnpm --filter @storyreel/db exec prisma db push
pnpm run seed

# 5. Run the apps (separate terminals). The worker needs its env loaded:
pnpm --filter @storyreel/web dev
# In a second terminal:
cd apps/worker
set -a
. ./.env
set +a
pnpm dev

# 6. Visit http://localhost:3000/api/auth/signin and sign in with
#    user@storyreel.dev (the local dev credential form asks for email only).
#    Then open http://localhost:3000/projects/new. Story and scene generation
#    use OpenAI; TTS uses Edge.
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
