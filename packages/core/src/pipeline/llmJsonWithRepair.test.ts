import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MockLLMProvider } from "../providers/mock/mockLLMProvider";
import type { ProviderContext } from "../providers/types";
import { callWithRepair } from "./llmJsonWithRepair";

const schema = z.object({ title: z.string() });

function noopCtx(): ProviderContext {
  return {
    credential: {
      id: "cred_1",
      provider: "openai",
      label: "test",
      enabled: true,
      status: "HEALTHY",
      cooldownUntil: null,
      quotaResetAt: null,
      maxConcurrency: 1,
      inFlight: 0,
      dailyLimit: null,
      usedToday: 0,
      priority: 100,
      lastError: null,
      lastCheckedAt: null,
      meta: null,
      secret: "test-secret",
    },
    signal: new AbortController().signal,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

function req() {
  return {
    system: "system prompt",
    input: ["original input"],
    schemaName: "test_schema",
    schema: {},
    zod: schema,
  };
}

describe("callWithRepair", () => {
  it("returns the first successful result with no repair call", async () => {
    const llm = new MockLLMProvider();
    llm.queueResult({ title: "ok" });

    const result = await callWithRepair(llm, req(), noopCtx(), {
      onRepairInput: () => {
        throw new Error("should not be called when the first call succeeds");
      },
    });

    expect(result).toEqual({ title: "ok" });
  });

  it("repairs once after an OUTPUT_INVALID failure, then succeeds", async () => {
    const llm = new MockLLMProvider();
    llm.queueError("OUTPUT_INVALID", "missing title");
    llm.queueResult({ title: "repaired" });

    let repairInputSeen: unknown;
    const result = await callWithRepair(llm, req(), noopCtx(), {
      onRepairInput: (errors) => {
        repairInputSeen = errors;
        return ["original input", `fix this: ${errors}`];
      },
    });

    expect(result).toEqual({ title: "repaired" });
    expect(repairInputSeen).toContain("missing title");
  });

  it("throws OUTPUT_INVALID after a second failed repair attempt, never calling a third time", async () => {
    const llm = new MockLLMProvider();
    llm.queueError("OUTPUT_INVALID", "first failure");
    llm.queueError("OUTPUT_INVALID", "second failure");
    llm.queueResult({ title: "should never be reached" });

    let repairCalls = 0;
    await expect(
      callWithRepair(llm, req(), noopCtx(), {
        onRepairInput: () => {
          repairCalls += 1;
          return ["retry input"];
        },
      }),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });

    expect(repairCalls).toBe(1);
  });

  it("propagates a non-OUTPUT_INVALID error without attempting a repair", async () => {
    const llm = new MockLLMProvider();
    llm.queueError("RATE_LIMITED", "slow down");

    await expect(
      callWithRepair(llm, req(), noopCtx(), {
        onRepairInput: () => {
          throw new Error("should not repair a non-OUTPUT_INVALID error");
        },
      }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});
