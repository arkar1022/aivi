# StoryReel worker image (ARCHITECTURE.md §1): Node.js + FFmpeg + Noto Sans
# Myanmar, for apps/worker (BullMQ jobs, FFmpeg render, provider calls).
#
# apps/worker does not exist yet at this task's build time (Task 4 adds it).
# This image copies the whole monorepo build context (COPY . .) instead of
# naming apps/worker directly, so the same Dockerfile builds standalone now
# and keeps working unchanged once apps/worker lands — no COPY line to add
# later. See ../.dockerignore for what is excluded from that context.
FROM node:20-bookworm-slim

# ffmpeg: export/render (§1). fonts-noto-core: ships Noto Sans Myanmar for
# Burmese subtitle/text shaping (SKILL.md non-negotiable #7).
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg \
        fontconfig \
        fonts-noto-core \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

# Placeholder until apps/worker exists: Task 4/7 replaces this with the
# real worker start command (e.g. `pnpm --filter @storyreel/worker start`).
CMD ["sh", "-c", "echo 'apps/worker not built yet - see Task 4/7' && sleep infinity"]
