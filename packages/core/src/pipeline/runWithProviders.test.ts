import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "../providers/ProviderError";
import { runWithProviders } from "./runWithProviders";

const noopSleep = async () => {};

describe("runWithProviders", () => {
  it("falls back across 2 providers when the first returns PROVIDER_UNAVAILABLE", async () => {
    const calls: string[] = [];
    const providers = ["provider-a", "provider-b"];

    const result = await runWithProviders({
      jobKind: "image",
      providers,
      maxAttemptsPerProvider: 1,
      sleep: noopSleep,
      call: async (provider) => {
        calls.push(provider);
        if (provider === "provider-a") {
          throw new ProviderError("PROVIDER_UNAVAILABLE", "provider-a is down");
        }
        return `ok-from-${provider}`;
      },
    });

    expect(result).toBe("ok-from-provider-b");
    expect(calls).toEqual(["provider-a", "provider-b"]);
  });

  it("retries RATE_LIMITED on the same provider with backoff before falling back", async () => {
    const attemptsByProvider: Record<string, number> = {};
    const sleep = vi.fn(noopSleep);

    const result = await runWithProviders({
      jobKind: "image",
      providers: ["only-provider"],
      maxAttemptsPerProvider: 3,
      sleep,
      jitter: () => 0,
      call: async (provider, attempt) => {
        attemptsByProvider[provider] = (attemptsByProvider[provider] ?? 0) + 1;
        if (attempt < 2) throw new ProviderError("RATE_LIMITED", "slow down");
        return "ok";
      },
    });

    expect(result).toBe("ok");
    expect(attemptsByProvider["only-provider"]).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("moves to the next credential immediately on AUTH_INVALID, with no retry on the same one", async () => {
    const calls: string[] = [];

    const result = await runWithProviders({
      jobKind: "llm",
      providers: ["bad-cred", "good-cred"],
      sleep: noopSleep,
      call: async (provider) => {
        calls.push(provider);
        if (provider === "bad-cred") throw new ProviderError("AUTH_INVALID", "invalid key");
        return "ok";
      },
    });

    expect(result).toBe("ok");
    expect(calls).toEqual(["bad-cred", "good-cred"]);
  });

  it("moves past credentials with no available capacity without retry backoff", async () => {
    const calls: string[] = [];
    const sleep = vi.fn(noopSleep);

    const result = await runWithProviders({
      jobKind: "video",
      providers: ["full-credential-pool", "next-provider"],
      sleep,
      call: async (provider) => {
        calls.push(provider);
        if (provider === "full-credential-pool") {
          throw new ProviderError("CREDENTIAL_UNAVAILABLE", "no eligible credential");
        }
        return "ok";
      },
    });

    expect(result).toBe("ok");
    expect(calls).toEqual(["full-credential-pool", "next-provider"]);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("repairs OUTPUT_INVALID once on the same provider, then fails the job without falling back", async () => {
    const calls: string[] = [];

    await expect(
      runWithProviders({
        jobKind: "llm",
        providers: ["only-provider", "never-reached"],
        sleep: noopSleep,
        call: async (provider) => {
          calls.push(provider);
          throw new ProviderError("OUTPUT_INVALID", "schema mismatch");
        },
      }),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });

    expect(calls).toEqual(["only-provider", "only-provider"]);
  });

  it("stops immediately on a terminal code (SAFETY_BLOCKED), with no retry and no fallback", async () => {
    const calls: string[] = [];

    await expect(
      runWithProviders({
        jobKind: "image",
        providers: ["provider-a", "provider-b"],
        sleep: noopSleep,
        call: async (provider) => {
          calls.push(provider);
          throw new ProviderError("SAFETY_BLOCKED", "blocked by moderation");
        },
      }),
    ).rejects.toMatchObject({ code: "SAFETY_BLOCKED" });

    expect(calls).toEqual(["provider-a"]);
  });

  it("throws the underlying error once every provider is exhausted", async () => {
    await expect(
      runWithProviders({
        jobKind: "video",
        providers: ["provider-a", "provider-b"],
        maxAttemptsPerProvider: 1,
        sleep: noopSleep,
        call: async () => {
          throw new ProviderError("PROVIDER_UNAVAILABLE", "down everywhere");
        },
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });
});
