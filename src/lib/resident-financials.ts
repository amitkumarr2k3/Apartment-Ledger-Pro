import { categoryMonthly, months12, type Category } from "./finance-mock";
import { isReportableIncomeCategory } from "./income-utils";

export function previousCompletedMonthLabel(now = new Date()): string {
  const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[previous.getMonth()]} '${String(previous.getFullYear()).slice(-2)}`;
}

export type ResidentMonthlyTotal = {
  month: string;
  collection: number;
  expense: number;
  net: number;
};

export function summarizeResidentFinancials(rows: ResidentMonthlyTotal[]) {
  const income = rows.reduce((sum, row) => sum + (row.collection || 0), 0);
  const expense = rows.reduce((sum, row) => sum + (row.expense || 0), 0);
  return { income, expense, net: income - expense };
}

export function getDefaulterPendingReceivables(expectedCollection: number, maintenanceCollected: number) {
  return Math.max(0, expectedCollection - maintenanceCollected);
}

export function getMaintenanceReportingStart(incomeTree: Category[]): string | null {
  const category = incomeTree.find((item) => /opening balance reference/i.test(item.name));
  if (!category) return null;
  const monthly = categoryMonthly(category);
  const index = monthly.findIndex((value) => value !== 0);
  return index >= 0 ? months12[index] ?? null : null;
}

export function getExpectedMaintenanceTotal(incomeTree: Category[], completedMonth = previousCompletedMonthLabel()): number {
  const category = incomeTree.find((item) => /expected collection reference/i.test(item.name));
  if (!category) return 0;
  const completedIndex = months12.indexOf(completedMonth);
  const startMonth = getMaintenanceReportingStart(incomeTree);
  const startIndex = startMonth ? Math.max(0, months12.indexOf(startMonth)) : 0;
  return totalBetweenIndexes(categoryMonthly(category), startIndex, completedIndex);
}

function totalBetweenIndexes(values: number[], startIndex: number, completedIndex: number): number {
  return values.reduce((sum, value, index) => index < startIndex || (completedIndex >= 0 && index > completedIndex) ? sum : sum + (value || 0), 0);
}

export function getCollectionProgress(expectedCollection: number, maintenanceCollected: number) {
  const collectedForProgress = Math.max(0, Math.min(maintenanceCollected, expectedCollection));
  return {
    expected: expectedCollection,
    collected: collectedForProgress,
    difference: Math.max(0, expectedCollection - maintenanceCollected),
    collectedPct: expectedCollection > 0 ? Math.min(100, (maintenanceCollected / expectedCollection) * 100) : 0,
  };
}

export function getMaintenanceMonthlyForDefaulterGap(incomeTree: Category[], monthCount = months12.length, completedMonth = previousCompletedMonthLabel()): number[] {
  const expected = incomeTree.find((category) => /expected collection reference/i.test(category.name));
  const expectedMonthly = expected ? categoryMonthly(expected) : [];
  const collected = getMaintenanceMonthly(incomeTree, monthCount, completedMonth);
  const startMonth = getMaintenanceReportingStart(incomeTree);
  const startIndex = startMonth ? Math.max(0, months12.indexOf(startMonth)) : 0;
  return collected.map((value, index) => index < startIndex ? 0 : Math.max(0, (expectedMonthly[index] || 0) - value));
}

export function getMaintenanceMonthly(incomeTree: Category[], monthCount = months12.length, completedMonth = previousCompletedMonthLabel()): number[] {
  const completedIndex = Math.max(-1, months12.indexOf(completedMonth));
  const startMonth = getMaintenanceReportingStart(incomeTree);
  const startIndex = startMonth ? Math.max(0, months12.indexOf(startMonth)) : 0;
  const result = new Array(monthCount).fill(0);
  incomeTree.forEach((category) => {
    category.vendors.forEach((vendor) => {
      vendor.items.forEach((item) => {
        if (item.name.trim().toLowerCase() !== "maintenance charge") return;
        item.monthly.forEach((value, index) => { if (index >= startIndex && index < monthCount && (completedIndex < 0 || index <= completedIndex)) result[index] += value || 0; });
      });
    });
  });
  return result;
}

export function getLatestDefaulterPending(incomeTree: Category[]): number {
  let monthly: number[] = [];
  incomeTree.filter((category) => /outstanding|arrears|default/i.test(category.name)).forEach((category) => {
    category.vendors.forEach((vendor) => {
      vendor.items.filter((item) => item.name.trim().toLowerCase() === "previous arrears brought forward").forEach((item) => {
        monthly = monthly.length ? monthly.map((value, index) => value + (item.monthly[index] || 0)) : [...item.monthly];
      });
    });
  });
  for (let index = monthly.length - 1; index >= 0; index--) if (monthly[index]) return monthly[index];
  return 0;
}

export function getContingencyMonthly(incomeTree: Category[]): number[] {
  const maintenance = getMaintenanceMonthly(incomeTree);
  const maintenanceRate = incomeTree.find((category) => /maintenance rate reference/i.test(category.name));
  const contingencyRate = incomeTree.find((category) => /contingency rate reference/i.test(category.name));
  const maintenanceMonthly = maintenanceRate ? categoryMonthly(maintenanceRate) : [];
  const contingencyMonthly = contingencyRate ? categoryMonthly(contingencyRate) : [];
  return maintenance.map((collected, index) => {
    const baseRate = maintenanceMonthly[index] || 0;
    return baseRate > 0 ? collected * ((contingencyMonthly[index] || 0) / baseRate) : 0;
  });
}

export function getContingencyFund(incomeTree: Category[]): number {
  return getContingencyMonthly(incomeTree).reduce((sum, value) => sum + value, 0);
}

export function buildResidentMonthlyTotals(incomeTree: Category[], expenseTree: Category[], completedMonth = previousCompletedMonthLabel()): ResidentMonthlyTotal[] {
  const endIndex = months12.indexOf(completedMonth);
  return months12.map((month, index) => {
    if (endIndex >= 0 && index > endIndex) return { month, collection: 0, expense: 0, net: 0 };
    const collection = incomeTree
      .filter((category) => isReportableIncomeCategory(category.name))
      .reduce((sum, category) => sum + (categoryMonthly(category)[index] || 0), 0);
    const expense = expenseTree.filter((category) => !/accounting adjustments?/i.test(category.name)).reduce(
      (sum, category) => sum + (categoryMonthly(category)[index] || 0),
      0,
    );
    return { month, collection, expense, net: collection - expense };
  });
}
