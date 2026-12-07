/**
 * M8 Hardening Task 6 load test (`pnpm run loadtest:m8`).
 *
 * Proves ARCHITECTURE.md §15's M8 bullet ("load test (10 concurrent
 * projects)") against a REAL running dev stack. Same local-dev operating
 * assumption as `scripts/smoke-m1.ts` (M1 Task 7): this script does not
 * boot `apps/web` or `apps/worker` itself -- Docker Compose
 * (`infra/docker-compose.yml`) is scoped to postgres/redis/minio only;
 * `apps/web` and `apps/worker` must already be running via `pnpm dev` in
 * their own terminals (or backgrounded by whoever drives this script)
 * before invocation. `smoke-m1.ts` makes the same assumption about
 * `apps/web` (it drives real HTTP against `WEB_URL`), so this mirrors it
 * for both apps.
 *
 * User/project split (judgment call, documented per the brief): drives 10
 * projects total, split across 5 distinct seeded users (2 projects each),
 * all 10 running concurrently. This is NOT 10 concurrent projects from one
 * user -- `apps/web/src/lib/rateLimit.ts`'s `checkConcurrentPipelines`
 * defaults to `limit = 3` in-flight (QUEUED/RUNNING) Job rows per user, so
 * one user driving 10 concurrent pipelines would trip its own rate limit
 * almost immediately (a false-positive block, not a real capacity
 * problem) rather than exercising the pipeline. `checkProjectsPerDay`
 * defaults to `limit = 10`/day/user, so 2 projects/user is comfortably
 * under that too. Splitting across users keeps "10 concurrent projects"
 * literal (ARCHITECTURE.md's own phrase, satisfied by 10 projects running
 * at once) while staying inside Task 2's real limits instead of needing a
 * workaround for them.
 *
 * Even with 2 projects/user, a single job-creation call
 * (characters/generate, scenes/run) can enqueue several Job rows at once
 * (one per character or per scene per stage), which can transiently push
 * a user's in-flight Job count over `checkConcurrentPipelines`'s limit of
 * 3 while that user's *other* project is mid-pipeline -- a real, expected
 * 429 `RATE_LIMITED` race between this user's two projects, not a bug.
 * `postWithRetry` below retries a 429 with backoff (jobs finish fast under
 * `MOCK_PROVIDERS=true`, freeing the quota) rather than treating it as a
 * hard failure.
 *
 * Export choice: ZIP, not MP4. A ZIP (`POST .../export {type:"zip"}`) still
 * exercises a real end-to-end `Job{type:"ZIP"}` through the worker
 * (archives whatever Assets exist), but needs no `Project.edl` gate and no
 * FFmpeg render -- cheaper and faster to verify than a full MP4 render for
 * a load test's purposes, where the point is proving concurrent pipelines
 * complete, not proving the renderer itself (that's `apps/worker`'s own
 * render tests' job). `POST .../edl/assemble` is still called first so the
 * EDL-build step itself is exercised end to end, same as a real user's
 * "Export" click would do before picking a format.
 *
 * Auth: identical approach to `smoke-m1.ts` -- drives the real Auth.js
 * (v5) dev-stub Credentials flow over plain HTTP (GET /api/auth/csrf +
 * POST /api/auth/callback/credentials by email only, per
 * `apps/web/src/auth.ts`), never a bypass. Users are upserted directly via
 * Prisma (same shape as `scripts/seed.ts`) since there is no signup API.
 *
 * Polling: job terminal status is read directly off the `Job.status`
 * column via Prisma (same "no authenticated read API for this row" shape
 * `smoke-m1.ts` establishes for `JobEvent`), since there is no
 * authenticated HTTP read for a single Job. Scene stage terminal status
 * (image/audio/clip) is read via the real `GET /api/projects/:id` API
 * (its `scenes[].imageStatus/audioStatus/clipStatus`), per the brief's own
 * suggestion -- that data is exposed there, so no DB reads are needed for
 * it.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "@storyreel/db";

const WEB_URL = process.env.WEB_URL ?? "http://localhost:3000";
const REQUEST_TIMEOUT_MS = 10_000;
const JOB_POLL_INTERVAL_MS = 500;
const JOB_POLL_TIMEOUT_MS = 60_000;
const SCENES_POLL_TIMEOUT_MS = 90_000;
const PROJECT_TIMEOUT_MS = 180_000; // generous but bounded overall per-project budget
const RETRY_429_INTERVAL_MS = 1_000;
const RETRY_429_MAX_ATTEMPTS = 30;

const NUM_USERS = 5;
const PROJECTS_PER_USER = 2;
const TOTAL_PROJECTS = NUM_USERS * PROJECTS_PER_USER; // 10

function parseSetCookies(res: Response): Map<string, string> {
  const jar = new Map<string, string>();
  const raw = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const headers = raw.length > 0 ? raw : [res.headers.get("set-cookie") ?? ""].filter(Boolean);
  for (const line of headers) {
    const [pair] = line.split(";");
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
  return jar;
}

function cookieHeader(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function signIn(email: string): Promise<string> {
  const jar = new Map<string, string>();

  const csrfRes = await fetch(`${WEB_URL}/api/auth/csrf`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!csrfRes.ok) throw new Error(`GET /api/auth/csrf failed: ${csrfRes.status}`);
  for (const [k, v] of parseSetCookies(csrfRes)) jar.set(k, v);
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };

  const body = new URLSearchParams({ csrfToken, email, json: "true" });
  const signInRes = await fetch(`${WEB_URL}/api/auth/callback/credentials`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: cookieHeader(jar),
    },
    body: body.toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  for (const [k, v] of parseSetCookies(signInRes)) jar.set(k, v);

  if (!jar.has("authjs.session-token") && !jar.has("__Secure-authjs.session-token")) {
    throw new Error(`sign-in did not return a session cookie (status ${signInRes.status}) for ${email}`);
  }

  return cookieHeader(jar);
}

/**
 * POSTs with a JSON body, retrying on 429 RATE_LIMITED (see module doc
 * comment: a user's own two concurrent projects can transiently trip
 * `checkConcurrentPipelines` against each other). Any other non-2xx status
 * throws immediately.
 */
async function postWithRetry(
  url: string,
  cookie: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  for (let attempt = 0; attempt < RETRY_429_MAX_ATTEMPTS; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_429_INTERVAL_MS));
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`POST ${url} failed: ${res.status} ${await res.text()}`);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }
  throw new Error(`POST ${url} still 429 RATE_LIMITED after ${RETRY_429_MAX_ATTEMPTS} retries`);
}

async function createUser(email: string): Promise<{ id: string; email: string }> {
  return prisma.user.upsert({
    where: { email },
    update: {},
    create: { id: randomUUID(), email, role: "USER" },
  });
}

async function createProject(cookie: string, title: string): Promise<string> {
  const { json } = await postWithRetry(`${WEB_URL}/api/projects`, cookie, {
    title,
    layout: "LANDSCAPE",
    style: "2D cartoon",
    targetSeconds: 15,
    genre: "folk tale",
    audience: "kids",
    brief: "M8 Task 6 load test project",
  });
  const { project } = json as { project: { id: string } };
  return project.id;
}

async function waitForJob(jobId: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new Error(`job ${jobId} disappeared`);
    if (job.status === "SUCCEEDED") return;
    if (job.status === "FAILED" || job.status === "CANCELLED") {
      throw new Error(`job ${jobId} (${job.type}) ended ${job.status}: ${job.errorCode ?? ""} ${job.errorMessage ?? ""}`);
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_INTERVAL_MS));
  }
  throw new Error(`job ${jobId} did not reach a terminal status within ${timeoutMs}ms`);
}

async function waitForJobs(jobIds: string[], timeoutMs: number): Promise<void> {
  await Promise.all(jobIds.map((id) => waitForJob(id, timeoutMs)));
}

async function lockCharacterImages(cookie: string, projectId: string): Promise<void> {
  const characters = await prisma.character.findMany({ where: { projectId }, orderBy: { order: "asc" } });
  for (const character of characters) {
    const asset = await prisma.asset.findFirst({
      where: { characterId: character.id, kind: "CHARACTER_IMAGE" },
      orderBy: { createdAt: "asc" },
    });
    if (!asset) {
      throw new Error(`no CHARACTER_IMAGE asset found for character ${character.id} (project ${projectId})`);
    }
    await postWithRetry(`${WEB_URL}/api/projects/${projectId}/characters/${character.id}/lock`, cookie, {
      assetId: asset.id,
    });
  }
}

type SceneStageStatus = "PENDING" | "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "BLOCKED" | "STALE" | "MANUAL";
const SCENE_TERMINAL: ReadonlySet<SceneStageStatus> = new Set(["SUCCEEDED", "FAILED", "BLOCKED", "STALE", "MANUAL"]);

async function waitForScenesTerminal(cookie: string, projectId: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${WEB_URL}/api/projects/${projectId}`, {
      headers: { cookie },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`GET /api/projects/${projectId} failed: ${res.status}`);
    const { project } = (await res.json()) as {
      project: { scenes: Array<{ imageStatus: SceneStageStatus; audioStatus: SceneStageStatus; clipStatus: SceneStageStatus }> };
    };

    if (project.scenes.length > 0) {
      const allTerminal = project.scenes.every(
        (s) => SCENE_TERMINAL.has(s.imageStatus) && SCENE_TERMINAL.has(s.audioStatus) && SCENE_TERMINAL.has(s.clipStatus),
      );
      if (allTerminal) {
        const failures = project.scenes.filter(
          (s) => s.imageStatus !== "SUCCEEDED" || s.audioStatus !== "SUCCEEDED" || s.clipStatus !== "SUCCEEDED",
        );
        if (failures.length > 0) {
          throw new Error(`project ${projectId}: ${failures.length}/${project.scenes.length} scenes did not fully SUCCEED: ${JSON.stringify(failures)}`);
        }
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_INTERVAL_MS));
  }
  throw new Error(`project ${projectId}: scenes did not reach a terminal status within ${timeoutMs}ms`);
}

interface ProjectResult {
  label: string;
  projectId?: string;
  ok: boolean;
  ms: number;
  error?: string;
}

async function runProject(userEmail: string, label: string): Promise<ProjectResult> {
  const start = Date.now();
  let projectId: string | undefined;
  try {
    await Promise.race([
      (async () => {
        const cookie = await signIn(userEmail);

        projectId = await createProject(cookie, `Load test ${label}`);

        const storyRes = await postWithRetry(`${WEB_URL}/api/projects/${projectId}/story/generate`, cookie);
        const { job: storyJob } = storyRes.json as { job: { id: string } };
        await waitForJob(storyJob.id, JOB_POLL_TIMEOUT_MS);

        const charactersRes = await postWithRetry(`${WEB_URL}/api/projects/${projectId}/characters/generate`, cookie, {});
        const { jobs: characterJobs } = charactersRes.json as { jobs: Array<{ id: string }> };
        await waitForJobs(characterJobs.map((j) => j.id), JOB_POLL_TIMEOUT_MS);

        await lockCharacterImages(cookie, projectId);

        // story/approve sets CHARACTERS_READY and enqueues SCENE_SCRIPT
        // (scenes/generate) in one request.
        const approveRes = await postWithRetry(`${WEB_URL}/projects/${projectId}/story/approve`, cookie, {});
        const approveJson = approveRes.json as { job?: { id: string } };
        if (approveJson.job) {
          await waitForJob(approveJson.job.id, JOB_POLL_TIMEOUT_MS);
        }

        await postWithRetry(`${WEB_URL}/projects/${projectId}/scenes/approve`, cookie, {});

        // Real product usage (apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx)
        // never requests "image"/"audio"/"clip" in one combined scenes/run
        // call -- each is its own separate button/request. "clip" depends on
        // a scene's own processed image already existing (videoClip.ts skips
        // with SCENE_IMAGE_NOT_READY, not a failure, if it doesn't yet) --
        // requesting all three together races the clip job against the image
        // job with no ordering guarantee between two independent BullMQ
        // queues, which this load test discovered for real (every clip stuck
        // PENDING, skipped, no automatic retry). Mirror the real UI's own
        // sequencing instead: image first (waited out), then audio + clip
        // together (neither depends on the other).
        const imageRunRes = await postWithRetry(`${WEB_URL}/api/projects/${projectId}/scenes/run`, cookie, {
          stages: ["image"],
        });
        const { jobs: imageJobs } = imageRunRes.json as { jobs: Array<{ id: string }> };
        if (imageJobs.length === 0) {
          throw new Error(`project ${projectId}: scenes/run(image) enqueued no jobs (no scenes generated?)`);
        }
        await waitForJobs(imageJobs.map((j) => j.id), JOB_POLL_TIMEOUT_MS);

        const runRes = await postWithRetry(`${WEB_URL}/api/projects/${projectId}/scenes/run`, cookie, {
          stages: ["audio", "clip"],
        });
        const { jobs: sceneJobs } = runRes.json as { jobs: Array<{ id: string }> };
        if (sceneJobs.length === 0) {
          throw new Error(`project ${projectId}: scenes/run(audio,clip) enqueued no jobs`);
        }

        await waitForScenesTerminal(cookie, projectId, SCENES_POLL_TIMEOUT_MS);

        await postWithRetry(`${WEB_URL}/api/projects/${projectId}/edl/assemble`, cookie, {});

        const exportRes = await postWithRetry(`${WEB_URL}/api/projects/${projectId}/export`, cookie, { type: "zip" });
        const { jobId: zipJobId } = exportRes.json as { jobId: string };
        await waitForJob(zipJobId, JOB_POLL_TIMEOUT_MS);
      })(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`project ${label} exceeded overall timeout of ${PROJECT_TIMEOUT_MS}ms`)), PROJECT_TIMEOUT_MS),
      ),
    ]);

    return { label, projectId, ok: true, ms: Date.now() - start };
  } catch (err) {
    return {
      label,
      projectId,
      ok: false,
      ms: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main() {
  console.log(`[loadtest] web: ${WEB_URL}`);
  console.log(
    `[loadtest] driving ${TOTAL_PROJECTS} concurrent projects across ${NUM_USERS} users (${PROJECTS_PER_USER}/user)`,
  );

  const users: string[] = [];
  for (let u = 0; u < NUM_USERS; u++) {
    const email = `loadtest-user-${u}@storyreel.dev`;
    await createUser(email);
    users.push(email);
  }
  console.log(`[loadtest] seeded users: ${users.join(", ")}`);

  const tasks: Array<Promise<ProjectResult>> = [];
  for (let u = 0; u < NUM_USERS; u++) {
    for (let p = 0; p < PROJECTS_PER_USER; p++) {
      const label = `user${u}-project${p}`;
      tasks.push(runProject(users[u], label));
    }
  }

  const overallStart = Date.now();
  const results = await Promise.all(tasks);
  const overallMs = Date.now() - overallStart;

  console.log("\n[loadtest] per-project results:");
  for (const r of results) {
    console.log(
      `  ${r.ok ? "PASS" : "FAIL"} ${r.label} (${r.projectId ?? "no-project-id"}) ${r.ms}ms${r.error ? ` -- ${r.error}` : ""}`,
    );
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\n[loadtest] ${passed}/${results.length} projects completed, ${failed} failed, overall ${overallMs}ms`);

  if (failed > 0) {
    console.log("FAIL");
    return 1;
  }
  console.log("PASS");
  return 0;
}

main()
  .then(async (code) => {
    await prisma.$disconnect();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(`[loadtest] fatal: ${err instanceof Error ? err.message : String(err)}`);
    console.log("FAIL");
    await prisma.$disconnect();
    process.exit(1);
  });
