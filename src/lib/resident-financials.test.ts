import { describe, expect, it } from "vitest";
import { months12, type Category } from "./finance-mock";
import { buildResidentMonthlyTotals, summarizeResidentFinancials, getLatestDefaulterPending, getContingencyFund, getMaintenanceMonthly, getCollectionProgress, getDefaulterPendingReceivables, getExpectedMaintenanceTotal, getContingencyMonthly, previousCompletedMonthLabel } from "./resident-financials";
import { buildTree } from "./hooks";

const category = (name: string, value: number): Category => ({
  name,
  vendors: [{ name: "Vendor", kind: "company", items: [{ name: "Item", monthly: months12.map((_, index) => index === 0 ? value : 0) }] }],
});

describe("resident monthly totals", () => {
  it("uses reportable income and expense transaction trees consistently", () => {
    const totals = buildResidentMonthlyTotals([category("Maintenance Collection", 100), category("Commercial Income", 20)], [category("Utilities", 70)]);
    expect(totals[0]).toEqual({ month: months12[0], collection: 120, expense: 70, net: 50 });
  });

  it("excludes reference, outstanding, arrears, default, and tax income", () => {
    const totals = buildResidentMonthlyTotals([
      category("Expected Collection Reference", 500),
      category("Maintenance Outstanding", 80),
      category("Previous Arrears", 40),
      category("Tax Collected (Liability)", 18),
      category("Facility Rental", 25),
    ], []);
    expect(totals[0].collection).toBe(25);
  });

  it("keeps zero months aligned to the shared month window", () => {
    const totals = buildResidentMonthlyTotals([], []);
    expect(totals).toHaveLength(months12.length);
    expect(totals.every((row) => row.expense === 0 && row.collection === 0)).toBe(true);
  });

  it("accumulates duplicate category/vendor/line-item rows in the same month", () => {
    const month = months12[0];
    const isoMonth = `20${month.slice(-2)}-${String(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(month.slice(0, 3)) + 1).padStart(2, "0")}-01`;
    const input = [
      { category: "Utilities", vendor: "Vendor A", line_item: "Electricity", month: isoMonth, amount: 10000 },
      { category: "Utilities", vendor: "Vendor A", line_item: "Electricity", month: isoMonth, amount: 25000 },
    ];
    const tree = buildTree(input);
    expect(tree[0].vendors[0].items[0].monthly[0]).toBe(350);
    expect(buildResidentMonthlyTotals([], tree)[0].expense).toBe(350);
  });

  it("hides accounting adjustment categories from resident totals", () => {
    const totals = buildResidentMonthlyTotals([], [category("Accounting Adjustments", 999), category("Utilities", 50)]);
    expect(totals[0].expense).toBe(50);
  });

  it("preserves paise precision while accumulating transactions", () => {
    const label = months12[0];
    const isoMonth = `20${label.slice(-2)}-${String(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(label.slice(0, 3)) + 1).padStart(2, "0")}-01`;
    const tree = buildTree([
      { category: "Utilities", vendor: "Vendor A", line_item: "Electricity", month: isoMonth, amount: 10001 },
      { category: "Utilities", vendor: "Vendor A", line_item: "Electricity", month: isoMonth, amount: 10002 },
    ]);
    expect(tree[0].vendors[0].items[0].monthly[0]).toBeCloseTo(200.03, 8);
  });

  it.each([
    ["single month", [{ month: "Apr '26", collection: 100, expense: 70, net: 30 }], 100, 70, 30],
    ["current FY selection", [
      { month: "Apr '26", collection: 100, expense: 70, net: 30 },
      { month: "May '26", collection: 125, expense: 80, net: 45 },
    ], 225, 150, 75],
    ["all available months", [
      { month: "Oct '25", collection: 40, expense: 25, net: 15 },
      { month: "Apr '26", collection: 100, expense: 70, net: 30 },
    ], 140, 95, 45],
  ])("returns identical summary values for %s", (_name, rows, income, expense, net) => {
    expect(summarizeResidentFinancials(rows as any)).toEqual({ income, expense, net });
  });

  it("excludes the current running month from every resident calculation", () => {
    const now = new Date(2026, 10, 15);
    expect(previousCompletedMonthLabel(now)).toBe("Oct '26");
    const completedMonth = previousCompletedMonthLabel(now);
    const index = months12.indexOf(completedMonth);
    const values = months12.map((_, i) => i === index ? 100 : i > index ? 999 : 50);
    const tree: Category[] = [{ name: "Maintenance Collection", vendors: [{ name: "Owners", kind: "resident", items: [{ name: "Maintenance Charge", monthly: values }] }] }];
    const monthly = getMaintenanceMonthly(tree, months12.length, completedMonth);
    expect(monthly[index] || 0).toBe(100);
    expect(monthly.slice(index + 1).every((value) => value === 0)).toBe(true);
  });

  it("starts maintenance reporting at the opening-balance month", () => {
    const startIndex = months12.indexOf("Oct '25");
    const expectedMonthly = months12.map((_, index) => index === startIndex - 1 ? 999 : 100);
    const collectedMonthly = months12.map((_, index) => index === startIndex - 1 ? 500 : 80);
    const tree: Category[] = [
      { name: "Opening Balance Reference", vendors: [{ name: "Rate Card", kind: "company", items: [{ name: "True Opening Balance", monthly: months12.map((_, index) => index === startIndex ? 706902 : 0) }] }] },
      { name: "Expected Collection Reference", vendors: [{ name: "Rate Card", kind: "company", items: [{ name: "Expected Collection", monthly: expectedMonthly }] }] },
      { name: "Maintenance Collection", vendors: [{ name: "Owners", kind: "resident", items: [{ name: "Maintenance Charge", monthly: collectedMonthly }] }] },
    ];
    expect(getMaintenanceMonthly(tree, months12.length, "Oct '26")[startIndex - 1]).toBe(0);
    expect(getExpectedMaintenanceTotal(tree, "Oct '26")).toBe((months12.indexOf("Oct '26") - startIndex + 1) * 100);
  });

  it("uses expected collection only through the previous completed month", () => {
    const completed = previousCompletedMonthLabel(new Date(2026, 10, 15));
    const index = months12.indexOf(completed);
    const monthly = months12.map((_, i) => i <= index ? 100 : 900);
    const tree: Category[] = [{ name: "Expected Collection Reference", vendors: [{ name: "Rate Card", kind: "company", items: [{ name: "Expected Collection", monthly }] }] }];
    expect(getExpectedMaintenanceTotal(tree, completed)).toBe((index + 1) * 100);
  });

  it("calculates collection difference as expected less maintenance collected", () => {
    expect(getCollectionProgress(3_000, 2_250)).toEqual({ expected: 3000, collected: 2250, difference: 750, collectedPct: 75 });
    expect(getCollectionProgress(3_000, 3_600)).toEqual({ expected: 3000, collected: 3000, difference: 0, collectedPct: 100 });
  });

  it("handles zero expected collection without division errors", () => {
    expect(getCollectionProgress(0, 500)).toEqual({ expected: 0, collected: 0, difference: 0, collectedPct: 0 });
  });

  it("calculates defaulter pending as expected minus actual maintenance", () => {
    expect(getDefaulterPendingReceivables(3_000, 2_250)).toBe(750);
    expect(getDefaulterPendingReceivables(3_000, 3_400)).toBe(0);
  });

  it("returns the latest defaulter balance without summing snapshots", () => {
    const tree: Category[] = [{ name: "Maintenance Outstanding", vendors: [{ name: "Apartment Owners", kind: "resident", items: [
      { name: "Previous Arrears Brought Forward", monthly: [100, 150, 0] },
    ] }] }];
    expect(getLatestDefaulterPending(tree)).toBe(150);
  });

  it("calculates contingency as the collected maintenance share", () => {
    const tree: Category[] = [
      { name: "Maintenance Rate Reference", vendors: [{ name: "Rate Card", kind: "company", items: [{ name: "Cost Per Sqft x100", monthly: [400] }] }] },
      { name: "Contingency Rate Reference", vendors: [{ name: "Rate Card", kind: "company", items: [{ name: "Contingency Per Sqft x100", monthly: [25] }] }] },
      { name: "Maintenance Collection", vendors: [{ name: "Apartment Owners", kind: "resident", items: [{ name: "Maintenance Charge", monthly: [1000] }] }] },
    ];
    expect(getMaintenanceMonthly(tree)[0]).toBe(1000);
    expect(getMaintenanceMonthly(tree).slice(1).every((value) => value === 0)).toBe(true);
    expect(getContingencyFund(tree)).toBe(62.5);
    expect(getContingencyMonthly(tree)[0]).toBe(62.5);
  });

  it("handles zero, negative, and duplicate month values deterministically", () => {
    const rows = [
      { month: "Apr '26", collection: 0, expense: 0, net: 0 },
      { month: "May '26", collection: 100, expense: 120, net: -20 },
      { month: "May '26", collection: 100, expense: 120, net: -20 },
    ];
    expect(summarizeResidentFinancials(rows)).toEqual({ income: 200, expense: 240, net: -40 });
  });
});
