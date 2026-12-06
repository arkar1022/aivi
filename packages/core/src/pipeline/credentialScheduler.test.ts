import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { CredentialScheduler, type CandidateCredential } from "./credentialScheduler";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

function cred(overrides: Partial<CandidateCredential> & { id: string }): CandidateCredential {
  return {
    provider: "gemini",
    enabled: true,
    status: "HEALTHY",
    cooldownUntil: null,
    quotaResetAt: null,
    maxConcurrency: 1,
    dailyLimit: null,
    usedToday: 0,
    priority: 100,
    ...overrides,
  };
}

describe("CredentialScheduler", () => {
  const redis = new Redis(REDIS_URL);
  let scheduler: CredentialScheduler;
  // Every scheduler (and the ioredis client it wraps) created across the suite's `it`s,
  // so afterEach can close all of them, not just the last-assigned one.
  const createdSchedulers: CredentialScheduler[] = [];

  function newScheduler(opts?: { leaseTtlMs?: number }): CredentialScheduler {
    const created = new CredentialScheduler(new Redis(REDIS_URL), opts);
    createdSchedulers.push(created);
    return created;
  }

  beforeAll(async () => {
    await redis.flushdb();
  });

  afterEach(async () => {
    await redis.flushdb();
    await Promise.all(createdSchedulers.map((s) => s.close()));
    createdSchedulers.length = 0;
  });

  afterAll(async () => {
    await redis.quit();
  });

  it("orders candidates by priority asc, inFlight asc, usedToday asc", async () => {
    scheduler = newScheduler();
    const low = cred({ id: "low-priority", priority: 200 });
    const highButBusier = cred({ id: "high-busier", priority: 10, usedToday: 50 });
    const highLessUsed = cred({ id: "high-less-used", priority: 10, usedToday: 5 });

    const lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [low, highButBusier, highLessUsed]);
    expect(lease?.credentialId).toBe("high-less-used");
  });

  it("filters out candidates at maxConcurrency, over dailyLimit, disabled, or in active COOLDOWN", async () => {
    scheduler = newScheduler();
    const disabled = cred({ id: "disabled", enabled: false, priority: 1 });
    const overDailyLimit = cred({ id: "over-daily", dailyLimit: 10, usedToday: 10, priority: 2 });
    const stillCoolingDown = cred({
      id: "cooling-down",
      status: "COOLDOWN",
      cooldownUntil: new Date(Date.now() + 60_000),
      priority: 3,
    });
    const healthy = cred({ id: "healthy", priority: 4 });

    const lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [
      disabled,
      overDailyLimit,
      stillCoolingDown,
      healthy,
    ]);
    expect(lease?.credentialId).toBe("healthy");
  });

  it("admits a COOLDOWN credential whose cooldownUntil has already passed", async () => {
    scheduler = newScheduler();
    const expiredCooldown = cred({
      id: "expired-cooldown",
      status: "COOLDOWN",
      cooldownUntil: new Date(Date.now() - 1000),
    });

    const lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [expiredCooldown]);
    expect(lease?.credentialId).toBe("expired-cooldown");
  });

  it("returns null when every candidate is at capacity", async () => {
    scheduler = newScheduler();
    const solo = cred({ id: "solo", maxConcurrency: 1 });
    const first = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    expect(first).not.toBeNull();

    const second = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    expect(second).toBeNull();
  });

  it("releases a lease so the credential is acquirable again", async () => {
    scheduler = newScheduler();
    const solo = cred({ id: "solo-release", maxConcurrency: 1 });
    const lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    expect(lease).not.toBeNull();

    await scheduler.release(lease!, "SUCCESS");
    const second = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    expect(second).not.toBeNull();
  });

  it("frees a lease once its TTL elapses, simulating a worker crash", async () => {
    scheduler = newScheduler({ leaseTtlMs: 50 });
    const solo = cred({ id: "ttl-cred", maxConcurrency: 1 });
    const first = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    expect(first).not.toBeNull();

    // No release() call: the worker "crashed" holding the lease.
    const whileLeased = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    expect(whileLeased).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 80));
    const afterTtl = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    expect(afterTtl).not.toBeNull();
  });

  it("sizes the lease TTL per jobType (slow jobType outlives a short one) when no explicit leaseTtlMs override is given", async () => {
    scheduler = newScheduler();
    const quick = cred({ id: "quick-job-cred", maxConcurrency: 1 });
    const slow = cred({ id: "slow-job-cred", maxConcurrency: 1 });

    const quickLease = await scheduler.acquire("gemini", "TTS", [quick]);
    const slowLease = await scheduler.acquire("gemini", "VIDEO_CLIP", [slow]);
    expect(quickLease).not.toBeNull();
    expect(slowLease).not.toBeNull();
    // VIDEO_CLIP's configured job timeout is far longer than TTS's, so its lease
    // should expire much later even though both were acquired at nearly the same time.
    expect(slowLease!.expiresAt - quickLease!.expiresAt).toBeGreaterThan(60_000);
  });

  it("moves a credential to COOLDOWN after 3 consecutive failures, with exponential backoff", async () => {
    scheduler = newScheduler();
    const solo = cred({ id: "flaky-cred", maxConcurrency: 1 });

    let lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    let result = await scheduler.release(lease!, "FAILURE");
    expect(result.status).toBe("HEALTHY");
    expect(result.consecutiveFailures).toBe(1);

    lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    result = await scheduler.release(lease!, "FAILURE");
    expect(result.status).toBe("HEALTHY");
    expect(result.consecutiveFailures).toBe(2);

    lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    result = await scheduler.release(lease!, "FAILURE");
    expect(result.status).toBe("COOLDOWN");
    expect(result.consecutiveFailures).toBe(3);
    expect(result.cooldownUntil).not.toBeNull();
    const backoffSec = (result.cooldownUntil!.getTime() - Date.now()) / 1000;
    expect(backoffSec).toBeGreaterThan(55);
    expect(backoffSec).toBeLessThanOrEqual(60);
  });

  it("escalates backoff level on repeated circuit-breaker trips (1m then 5m)", async () => {
    scheduler = newScheduler();
    const solo = cred({ id: "repeat-trip-cred", maxConcurrency: 1 });

    let lease: Awaited<ReturnType<CredentialScheduler["acquire"]>> = null;
    let result: Awaited<ReturnType<CredentialScheduler["release"]>> | null = null;
    for (let i = 0; i < 3; i += 1) {
      lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
      result = await scheduler.release(lease!, "FAILURE");
    }
    expect(result!.status).toBe("COOLDOWN");
    const firstBackoffSec = (result!.cooldownUntil!.getTime() - Date.now()) / 1000;
    expect(firstBackoffSec).toBeGreaterThan(55);

    // Cooldown lifted (simulate time passing) by forcing the credential HEALTHY again via a fresh candidate,
    // then trip the breaker a second time: backoff should escalate to the next level (~5m).
    for (let i = 0; i < 3; i += 1) {
      lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
      result = await scheduler.release(lease!, "FAILURE");
    }
    expect(result!.status).toBe("COOLDOWN");
    const secondBackoffSec = (result!.cooldownUntil!.getTime() - Date.now()) / 1000;
    expect(secondBackoffSec).toBeGreaterThan(290);
    expect(secondBackoffSec).toBeLessThanOrEqual(300);
  });

  it("moves AUTH_INVALID straight to INVALID, bypassing the failure counter", async () => {
    scheduler = newScheduler();
    const solo = cred({ id: "auth-invalid-cred", maxConcurrency: 1 });
    const lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    const result = await scheduler.release(lease!, "AUTH_INVALID");
    expect(result.status).toBe("INVALID");
  });

  it("moves QUOTA_EXHAUSTED to a QUOTA_EXHAUSTED status without touching the failure counter", async () => {
    scheduler = newScheduler();
    const solo = cred({ id: "quota-cred", maxConcurrency: 1 });

    // One real FAILURE first, so we can prove QUOTA_EXHAUSTED doesn't reset or
    // increment the failure counter either.
    let lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    let result = await scheduler.release(lease!, "FAILURE");
    expect(result.consecutiveFailures).toBe(1);

    const quotaResetAt = new Date(Date.now() + 3_600_000);
    lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    result = await scheduler.release(lease!, "QUOTA_EXHAUSTED", quotaResetAt);
    expect(result.status).toBe("QUOTA_EXHAUSTED");
    expect(result.cooldownUntil).toEqual(quotaResetAt);
    expect(result.consecutiveFailures).toBe(0);

    // The failure counter from the earlier FAILURE release is untouched, so one more
    // FAILURE should read back as consecutiveFailures 2, not 1 (reset) or a jump.
    lease = await scheduler.acquire("gemini", "SCENE_IMAGE", [solo]);
    result = await scheduler.release(lease!, "FAILURE");
    expect(result.consecutiveFailures).toBe(2);
  });

  it("applies exactly N atomic failure increments under N concurrent FAILURE releases (no lost update, no double-escalation)", async () => {
    scheduler = newScheduler();
    const solo = cred({ id: "concurrent-failure-cred", maxConcurrency: 9 });

    // Acquire 9 independent leases up front (maxConcurrency 9 so none are rejected),
    // then release all 9 as FAILURE concurrently. With CONSECUTIVE_FAILURE_THRESHOLD = 3,
    // 9 atomic increments must trip the breaker exactly 3 times (9 / 3), landing the
    // backoff level at exactly 3 — not more (double-increment) and not less (dropped failure).
    const leases = await Promise.all(
      Array.from({ length: 9 }, () => scheduler.acquire("gemini", "SCENE_IMAGE", [solo])),
    );
    expect(leases.every((l) => l !== null)).toBe(true);

    const results = await Promise.all(leases.map((lease) => scheduler.release(lease!, "FAILURE")));
    expect(results.some((r) => r.status === "COOLDOWN")).toBe(true);

    const backoffLevel = await redis.get("storyreel:cred:concurrent-failure-cred:backoffLevel");
    expect(Number(backoffLevel)).toBe(3);
    const failures = await redis.get("storyreel:cred:concurrent-failure-cred:failures");
    expect(Number(failures)).toBe(0); // reset by the 9th (3rd trip) increment
  });
});
