/**
 * M1 end-to-end smoke test (Task 7, `pnpm run smoke:m1`).
 *
 * Proves ARCHITECTURE.md §15's M1 bullet ("the whole pipeline can run end
 * to end on mock providers") against a REAL running dev stack: it does
 * not boot `apps/web` or `apps/worker` itself — per the local-dev
 * convention (Docker Compose is scoped to postgres/redis/minio only;
 * `apps/web` and `apps/worker` run via `pnpm dev` in separate terminals),
 * both must already be running before this script is invoked.
 *
 * Auth approach (judgment call, see task-07.md receipt): rather than
 * hitting the DB directly to fabricate a Job row, this script drives the
 * REAL Auth.js (v5) dev-stub Credentials flow over plain HTTP exactly as
 * a browser would — GET /api/auth/csrf for a CSRF token + cookie, POST
 * /api/auth/callback/credentials with that token and the seeded user's
 * email (the dev-stub `authorize()` in apps/web/src/auth.ts looks up by
 * email only, per Task 5), capturing the resulting session cookie. That
 * cookie then drives real POST /api/projects and POST
 * /api/projects/:id/story/generate calls — genuine end-to-end proof of
 * the auth + API layer, not a bypass. Only the final wait step reads the
 * DB directly (polling `JobEvent` rows), which the brief explicitly calls
 * "simplest" — there is no authenticated read API for JobEvent rows (only
 * the SSE stream, which this script does not need to parse to prove the
 * pipeline ran).
 */
import { prisma } from "@storyreel/db";
import { SEED_USER_EMAIL } from "./seed";

const WEB_URL = process.env.WEB_URL ?? "http://localhost:3000";
const POLL_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 500;
const REQUEST_TIMEOUT_MS = 10_000;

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
    throw new Error(
      `sign-in did not return a session cookie (status ${signInRes.status}); seeded user "${email}" may be missing — run pnpm run seed first`,
    );
  }

  return cookieHeader(jar);
}

async function createProject(cookie: string): Promise<string> {
  const res = await fetch(`${WEB_URL}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      title: "M1 smoke test project",
      layout: "LANDSCAPE",
      style: "2D cartoon",
      targetSeconds: 30,
      genre: "folk tale",
      audience: "kids",
      brief: "Task 7 smoke test brief",
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status !== 201) {
    throw new Error(`POST /api/projects expected 201, got ${res.status}: ${await res.text()}`);
  }
  const { project } = (await res.json()) as { project: { id: string } };
  return project.id;
}

async function generateStory(cookie: string, projectId: string): Promise<string> {
  const res = await fetch(`${WEB_URL}/api/projects/${projectId}/story/generate`, {
    method: "POST",
    headers: { cookie },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status !== 202 && res.status !== 200) {
    throw new Error(`POST .../story/generate expected 202, got ${res.status}: ${await res.text()}`);
  }
  const { job } = (await res.json()) as { job: { id: string } };
  return job.id;
}

async function waitForSucceeded(jobId: string): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const events = await prisma.jobEvent.findMany({ where: { jobId }, orderBy: { at: "asc" } });
    if (events.some((e) => e.message === "SUCCEEDED")) return;
    if (events.some((e) => e.message === "FAILED")) {
      const failed = events.find((e) => e.message === "FAILED");
      throw new Error(`job ${jobId} FAILED: ${JSON.stringify(failed?.data)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`job ${jobId} did not reach SUCCEEDED within ${POLL_TIMEOUT_MS}ms`);
}

async function main() {
  console.log(`[smoke] web: ${WEB_URL}`);
  console.log(`[smoke] signing in as ${SEED_USER_EMAIL}`);
  const cookie = await signIn(SEED_USER_EMAIL);

  console.log("[smoke] creating project");
  const projectId = await createProject(cookie);
  console.log(`[smoke] project ${projectId} created`);

  console.log("[smoke] enqueuing story:generate");
  const jobId = await generateStory(cookie, projectId);
  console.log(`[smoke] job ${jobId} enqueued, polling JobEvent for SUCCEEDED`);

  await waitForSucceeded(jobId);
  console.log("[smoke] job SUCCEEDED");
  console.log("PASS");
}

main()
  .then(async () => {
    await prisma.$disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(`[smoke] ${err instanceof Error ? err.message : String(err)}`);
    console.log("FAIL");
    await prisma.$disconnect();
    process.exit(1);
  });
