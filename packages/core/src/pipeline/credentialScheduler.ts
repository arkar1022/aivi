import { Redis } from "ioredis";
import type { CredStatus } from "../schemas";

/**
 * The DB-mirrored view of a credential the scheduler chooses between.
 * packages/core has no Prisma access; the caller (apps/worker) queries
 * `ProviderCredential` rows and passes the relevant fields in. The
 * scheduler itself only owns the live, atomic Redis state (lease counts,
 * consecutive-failure counter, backoff level) per ARCHITECTURE.md §8.1.
 */
export interface CandidateCredential {
  id: string;
  provider: string;
  enabled: boolean;
  status: CredStatus;
  cooldownUntil: Date | null;
  quotaResetAt: Date | null;
  maxConcurrency: number;
  dailyLimit: number | null;
  usedToday: number;
  priority: number;
}

export interface AcquireLease {
  credentialId: string;
  leaseId: string;
  /** ms since epoch the lease expires if never released (worker-crash safety). */
  expiresAt: number;
}

export type AcquireOutcome = "SUCCESS" | "AUTH_INVALID" | "FAILURE" | "CANCELLED" | "QUOTA_EXHAUSTED";

export interface ReleaseResult {
  credentialId: string;
  /** status the caller should persist back onto the ProviderCredential row. */
  status: CredStatus;
  cooldownUntil: Date | null;
  consecutiveFailures: number;
}

/** Thrown by `acquire`/`release`/`liveInFlight` instead of a raw ioredis error, so a
 * caller can log/alert on a Redis-unreachable condition rather than seeing an opaque
 * connection error (or, with ioredis's defaults, hanging on an offline-queued command). */
export class CredentialSchedulerRedisError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CredentialSchedulerRedisError";
  }
}

const BACKOFF_SEC_BY_LEVEL = [60, 300, 900, 3600]; // 1m, 5m, 15m, 1h (last repeats)
const CONSECUTIVE_FAILURE_THRESHOLD = 3;

/** Hygiene TTL for the breaker bookkeeping keys (failures/backoffLevel), so a disabled
 * or deleted credential's keys don't persist in Redis forever (MINOR finding). */
const BREAKER_KEY_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

/** Per-jobType job timeout, used to size the lease TTL (ARCHITECTURE.md §8.1: "lease
 * with TTL (job timeout + margin)"). Quick jobs get a short lease; slow ones (video
 * generation, rendering) get a long one, so a worker crash is detected promptly without
 * a slow job's lease expiring (and the credential double-acquired) while it's still
 * legitimately running. */
const JOB_TIMEOUT_MS_BY_TYPE: Record<string, number> = {
  STORY_PLAN: 60_000,
  CHARACTER_IMAGE: 120_000,
  OBJECT_IMAGE: 120_000,
  SCENE_SCRIPT: 60_000,
  SCENE_IMAGE: 120_000,
  VIDEO_CLIP: 600_000,
  TTS: 60_000,
  FIT_CHECK: 60_000,
  RENDER: 600_000,
  ZIP: 180_000,
};
const DEFAULT_JOB_TIMEOUT_MS = 5 * 60_000;
const LEASE_TTL_MARGIN_MS = 30_000;

function backoffSecForLevel(level: number): number {
  const idx = Math.min(level, BACKOFF_SEC_BY_LEVEL.length - 1);
  return BACKOFF_SEC_BY_LEVEL[idx]!;
}

function wrapRedisError(err: unknown, op: string): never {
  if (err instanceof CredentialSchedulerRedisError) throw err;
  throw new CredentialSchedulerRedisError(
    `CredentialScheduler: Redis operation failed during ${op}`,
    { cause: err },
  );
}

// KEYS[1] = leases zset for this credential, ARGV[1] = now ms, ARGV[2] = lease TTL ms,
// ARGV[3] = maxConcurrency, ARGV[4] = leaseId.
// Atomically drops expired leases, and if under maxConcurrency adds the new lease.
// Returns 1 on success, 0 if at capacity.
const ACQUIRE_LUA = `
local leasesKey = KEYS[1]
local now = tonumber(ARGV[1])
local ttlMs = tonumber(ARGV[2])
local maxConcurrency = tonumber(ARGV[3])
local leaseId = ARGV[4]

redis.call("ZREMRANGEBYSCORE", leasesKey, "-inf", now)
local current = redis.call("ZCARD", leasesKey)
if current >= maxConcurrency then
  return 0
end
redis.call("ZADD", leasesKey, now + ttlMs, leaseId)
redis.call("PEXPIRE", leasesKey, ttlMs * 2)
return 1
`;

// KEYS[1] = failuresKey, KEYS[2] = backoffLevelKey, ARGV[1] = threshold, ARGV[2] = key TTL sec.
// Atomically increments the consecutive-failure counter; once it reaches the threshold,
// resets it and escalates the backoff level, all as one Redis round trip so two
// concurrent FAILURE releases can never double-increment the backoff level or drop a
// failure (replaces the prior non-atomic INCR-then-SET+INCR sequence).
// Returns { failures (post-increment, pre-reset), newBackoffLevel (0 if not tripped) }.
const RELEASE_FAILURE_LUA = `
local failuresKey = KEYS[1]
local backoffLevelKey = KEYS[2]
local threshold = tonumber(ARGV[1])
local keyTtlSec = tonumber(ARGV[2])

local failures = redis.call("INCR", failuresKey)
redis.call("EXPIRE", failuresKey, keyTtlSec)

if failures >= threshold then
  redis.call("SET", failuresKey, 0)
  redis.call("EXPIRE", failuresKey, keyTtlSec)
  local level = redis.call("INCR", backoffLevelKey)
  redis.call("EXPIRE", backoffLevelKey, keyTtlSec)
  return {failures, level}
end
return {failures, 0}
`;

export class CredentialScheduler {
  constructor(
    private redis: Redis,
    private opts: { leaseTtlMs?: number } = {},
  ) {}

  static fromUrl(redisUrl: string, opts: { leaseTtlMs?: number } = {}): CredentialScheduler {
    // maxRetriesPerRequest bounds ioredis's per-command retry so a command fails fast
    // (surfaced as CredentialSchedulerRedisError) instead of the library's default
    // infinite-retry/offline-queue behavior silently hanging acquire/release.
    return new CredentialScheduler(new Redis(redisUrl, { maxRetriesPerRequest: 3 }), opts);
  }

  private leasesKey(credentialId: string): string {
    return `storyreel:cred:${credentialId}:leases`;
  }

  private failuresKey(credentialId: string): string {
    return `storyreel:cred:${credentialId}:failures`;
  }

  private backoffLevelKey(credentialId: string): string {
    return `storyreel:cred:${credentialId}:backoffLevel`;
  }

  /** Current count of live (non-expired) leases for a credential, for ordering/tests. */
  async liveInFlight(credentialId: string, now = Date.now()): Promise<number> {
    try {
      const key = this.leasesKey(credentialId);
      await this.redis.zremrangebyscore(key, "-inf", now);
      return await this.redis.zcard(key);
    } catch (err) {
      wrapRedisError(err, "liveInFlight");
    }
  }

  /**
   * acquire(provider, jobType): filters candidates per ARCHITECTURE.md §8.1,
   * orders by priority asc / inFlight asc / usedToday asc, then atomically
   * leases the first that still has capacity (Lua script, race-safe).
   * Lease TTL is sized per jobType (job timeout + margin), not a single flat
   * default, unless the constructor was given an explicit `leaseTtlMs` override.
   */
  async acquire(
    _provider: string,
    jobType: string,
    candidates: CandidateCredential[],
    now: Date = new Date(),
  ): Promise<AcquireLease | null> {
    try {
      const nowMs = now.getTime();
      const jobTimeoutMs = JOB_TIMEOUT_MS_BY_TYPE[jobType] ?? DEFAULT_JOB_TIMEOUT_MS;
      const leaseTtlMs = this.opts.leaseTtlMs ?? jobTimeoutMs + LEASE_TTL_MARGIN_MS;

      const eligible = candidates.filter((c) => {
        if (!c.enabled) return false;
        // Bug fix: this previously checked `quotaResetAt` for BOTH statuses,
        // which is the wrong field for COOLDOWN -- `release()`'s own
        // circuit-breaker path (3 consecutive failures) only ever sets
        // `cooldownUntil` on its ReleaseResult, never `quotaResetAt` (that
        // field is QUOTA_EXHAUSTED's own recovery timestamp, set
        // separately). With the old check, a credential the breaker put
        // into COOLDOWN had `quotaResetAt === null` forever, so `!!c.
        // quotaResetAt` was always false and the credential could never be
        // re-admitted once its cooldown passed -- a permanent, silent loss
        // of that credential from the rotation until someone manually
        // reset it in the admin UI. Each status now checks its own real
        // recovery field.
        const statusOk = c.status === "HEALTHY" ||
          (c.status === "COOLDOWN" && !!c.cooldownUntil && c.cooldownUntil.getTime() <= nowMs) ||
          (c.status === "QUOTA_EXHAUSTED" && !!c.quotaResetAt && c.quotaResetAt.getTime() <= nowMs);
        if (!statusOk) return false;
        if (c.dailyLimit != null && c.usedToday >= c.dailyLimit) return false;
        return true;
      });

      const withLiveInFlight = await Promise.all(
        eligible.map(async (c) => ({ cred: c, inFlight: await this.liveInFlight(c.id, nowMs) })),
      );

      const ordered = withLiveInFlight
        .filter(({ cred, inFlight }) => inFlight < cred.maxConcurrency)
        .sort((a, b) => a.cred.priority - b.cred.priority || a.inFlight - b.inFlight || a.cred.usedToday - b.cred.usedToday);

      for (const { cred } of ordered) {
        const leaseId = `${cred.id}:${nowMs}:${Math.random().toString(36).slice(2)}`;
        const result = await this.redis.eval(
          ACQUIRE_LUA,
          1,
          this.leasesKey(cred.id),
          nowMs,
          leaseTtlMs,
          cred.maxConcurrency,
          leaseId,
        );
        if (result === 1) {
          return { credentialId: cred.id, leaseId, expiresAt: nowMs + leaseTtlMs };
        }
        // Lost the race (another worker leased it between our read and our Lua call); try the next candidate.
      }
      return null;
    } catch (err) {
      wrapRedisError(err, "acquire");
    }
  }

  /**
   * release(cred, outcome): decrements inFlight (drops the lease), and
   * applies the circuit breaker: 3 consecutive failures → COOLDOWN with
   * exponential backoff (1m/5m/15m/1h); AUTH_INVALID → INVALID immediately;
   * QUOTA_EXHAUSTED → QUOTA_EXHAUSTED without touching the failure counter
   * (an expected, deterministic condition, not a flakiness signal).
   */
  async release(
    lease: AcquireLease,
    outcome: AcquireOutcome,
    quotaResetAt: Date | null = null,
  ): Promise<ReleaseResult> {
    try {
      await this.redis.zrem(this.leasesKey(lease.credentialId), lease.leaseId);

      if (outcome === "AUTH_INVALID") {
        await this.redis.set(this.failuresKey(lease.credentialId), 0, "EX", BREAKER_KEY_TTL_SEC);
        return { credentialId: lease.credentialId, status: "INVALID", cooldownUntil: null, consecutiveFailures: 0 };
      }

      if (outcome === "QUOTA_EXHAUSTED") {
        // Does not touch failuresKey/backoffLevelKey: quota exhaustion is expected and
        // deterministic, not a flakiness signal the circuit breaker should react to.
        return {
          credentialId: lease.credentialId,
          status: "QUOTA_EXHAUSTED",
          cooldownUntil: quotaResetAt,
          consecutiveFailures: 0,
        };
      }

      if (outcome === "SUCCESS" || outcome === "CANCELLED") {
        await this.redis.set(this.failuresKey(lease.credentialId), 0, "EX", BREAKER_KEY_TTL_SEC);
        await this.redis.set(this.backoffLevelKey(lease.credentialId), 0, "EX", BREAKER_KEY_TTL_SEC);
        return { credentialId: lease.credentialId, status: "HEALTHY", cooldownUntil: null, consecutiveFailures: 0 };
      }

      // outcome === "FAILURE"
      const [consecutiveFailures, newBackoffLevel] = (await this.redis.eval(
        RELEASE_FAILURE_LUA,
        2,
        this.failuresKey(lease.credentialId),
        this.backoffLevelKey(lease.credentialId),
        CONSECUTIVE_FAILURE_THRESHOLD,
        BREAKER_KEY_TTL_SEC,
      )) as [number, number];

      if (newBackoffLevel > 0) {
        const backoffSec = backoffSecForLevel(newBackoffLevel - 1);
        const cooldownUntil = new Date(Date.now() + backoffSec * 1000);
        return { credentialId: lease.credentialId, status: "COOLDOWN", cooldownUntil, consecutiveFailures };
      }
      return { credentialId: lease.credentialId, status: "HEALTHY", cooldownUntil: null, consecutiveFailures };
    } catch (err) {
      wrapRedisError(err, "release");
    }
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}
