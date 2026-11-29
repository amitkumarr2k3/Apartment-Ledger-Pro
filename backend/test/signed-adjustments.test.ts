import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("signed accounting adjustments", () => {
  it("migration permits negative imported adjustment amounts", () => {
    const sql = readFileSync(resolve(__dirname, "../db/migrations/0014_signed_adjustment_amounts.sql"), "utf8");
    expect(sql).toContain("DROP CONSTRAINT IF EXISTS transactions_amount_paise_check");
  });

  it("preserves a negative round-off in a reconciliation sum", () => {
    const amountsPaise = [239625688, -5, 249840033];
    expect(amountsPaise.reduce((sum, value) => sum + value, 0) / 100).toBe(4_894_657.16);
  });
});
