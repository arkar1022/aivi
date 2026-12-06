import { describe, expect, it } from "vitest";
import { usageLedgerSchema } from "./usageLedger";

const validUsageLedger = {
  id: "ledger_1",
  projectId: "proj_1",
  provider: "gemini",
  units: 1,
  unitType: "image",
  costUsd: 0.07,
  at: new Date(),
};

describe("usageLedgerSchema", () => {
  it("round-trips a valid usage ledger entry", () => {
    const parsed = usageLedgerSchema.parse(validUsageLedger);
    expect(parsed.costUsd).toBe(0.07);
  });

  it("rejects a usage ledger entry missing a required field (unitType)", () => {
    const { unitType: _unitType, ...missingUnitType } = validUsageLedger;
    expect(() => usageLedgerSchema.parse(missingUnitType)).toThrow();
  });
});
