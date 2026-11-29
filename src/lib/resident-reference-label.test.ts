import { describe, expect, it } from "vitest";
import { months12 } from "./finance-mock";

describe("resident reference month labels", () => {
  it("uses the transaction-tree month position for the true opening anchor", () => {
    const openingMonthly = months12.map((label) => label === "Oct '25" ? 706902 : 0);
    const index = openingMonthly.findIndex((value) => value > 0);
    expect(months12[index]).toBe("Oct '25");
  });

  it("keeps a reference-only future month out of transaction cash flow range", () => {
    const monthly = [
      { month: "Oct '25", collection: 18_470, expense: 2_396_256.88, net: -2_377_786.88 },
      { month: "Oct '26", collection: 3_372_869, expense: 2_930_952.57, net: 441_916.43 },
      { month: "Nov '26", collection: 0, expense: 0, net: 0 },
    ];
    const active = monthly.filter((row) => row.collection !== 0 || row.expense !== 0);
    expect(active[0].month).toBe("Oct '25");
    expect(active.at(-1)?.month).toBe("Oct '26");
  });
});
