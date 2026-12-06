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

export type AcquireOutcome = "SUCCESS" | "AUTH_INVALID" | "FAILURE" | "CANCELLED";

export interface ReleaseResult {
  credentialId: string;
  /** status the caller should persist back onto the ProviderCredential row. */
  status: CredStatus;
  cooldownUntil: Date | null;
  consecutiveFailures: number;
}

const BACKOFF_SEC_BY_LEVEL = [60, 300, 900, 3600]; // 1m, 5m, 15m, 1h (last repeats)
const CONSECUTIVE_FAILURE_THRESHOLD = 3;

function backoffSecForLevel(level: number): number {
  const idx = Math.min(level, BACKOFF_SEC_BY_LEVEL.length - 1);
  return BACKOFF_SEC_BY_LEVEL[idx]!;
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
return 1
`;

export class CredentialScheduler {
  constructor(
    private redis: Redis,
    private opts: { leaseTtlMs?: number } = {},
  ) {}

  static fromUrl(redisUrl: string, opts: { leaseTtlMs?: number } = {}): CredentialScheduler {
    return new CredentialScheduler(new Redis(redisUrl), opts);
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
    const key = this.leasesKey(credentialId);
    await this.redis.zremrangebyscore(key, "-inf", now);
    return this.redis.zcard(key);
  }

  /**
   * acquire(provider, jobType): filters candidates per ARCHITECTURE.md §8.1,
   * orders by priority asc / inFlight asc / usedToday asc, then atomically
   * leases the first that still has capacity (Lua script, race-safe).
   */
  async acquire(
    _provider: string,
    _jobType: string,
    candidates: CandidateCredential[],
    now: Date = new Date(),
  ): Promise<AcquireLease | null> {
    const nowMs = now.getTime();
    const leaseTtlMs = this.opts.leaseTtlMs ?? 5 * 60_000;

    const eligible = candidates.filter((c) => {
      if (!c.enabled) return false;
      const statusOk = c.status === "HEALTHY" || (c.status === "COOLDOWN" && !!c.cooldownUntil && c.cooldownUntil.getTime() < nowMs);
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
  }

  /**
   * release(cred, outcome): decrements inFlight (drops the lease), and
   * applies the circuit breaker: 3 consecutive failures → COOLDOWN with
   * exponential backoff (1m/5m/15m/1h); AUTH_INVALID → INVALID immediately.
   */
  async release(lease: AcquireLease, outcome: AcquireOutcome): Promise<ReleaseResult> {
    await this.redis.zrem(this.leasesKey(lease.credentialId), lease.leaseId);

    if (outcome === "AUTH_INVALID") {
      await this.redis.set(this.failuresKey(lease.credentialId), 0);
      return { credentialId: lease.credentialId, status: "INVALID", cooldownUntil: null, consecutiveFailures: 0 };
    }

    if (outcome === "SUCCESS" || outcome === "CANCELLED") {
      await this.redis.set(this.failuresKey(lease.credentialId), 0);
      await this.redis.set(this.backoffLevelKey(lease.credentialId), 0);
      return { credentialId: lease.credentialId, status: "HEALTHY", cooldownUntil: null, consecutiveFailures: 0 };
    }

    // outcome === "FAILURE"
    const consecutiveFailures = await this.redis.incr(this.failuresKey(lease.credentialId));
    if (consecutiveFailures >= CONSECUTIVE_FAILURE_THRESHOLD) {
      // Reset the streak so the next trip (after this cooldown lifts) counts its own
      // 3 consecutive failures before escalating the backoff level again.
      await this.redis.set(this.failuresKey(lease.credentialId), 0);
      const level = await this.redis.incr(this.backoffLevelKey(lease.credentialId));
      const backoffSec = backoffSecForLevel(level - 1);
      const cooldownUntil = new Date(Date.now() + backoffSec * 1000);
      return { credentialId: lease.credentialId, status: "COOLDOWN", cooldownUntil, consecutiveFailures };
    }
    return { credentialId: lease.credentialId, status: "HEALTHY", cooldownUntil: null, consecutiveFailures };
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}
