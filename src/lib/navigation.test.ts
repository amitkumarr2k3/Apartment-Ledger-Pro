import { describe, expect, it } from "vitest";

function appendPeriod(target: string, period: string): string {
  const url = new URL(target, "http://local.test");
  url.searchParams.set("period", period);
  return `${url.pathname}${url.search}`;
}

describe("dashboard navigation period retention", () => {
  it("preserves the selected period when opening drill-down", () => {
    expect(appendPeriod("/resident/drilldown?head=expense&category=Utilities", "all-months"))
      .toBe("/resident/drilldown?head=expense&category=Utilities&period=all-months");
  });

  it("replaces stale period values rather than appending duplicates", () => {
    expect(appendPeriod("/resident/drilldown?period=fy&head=expense", "all-months"))
      .toBe("/resident/drilldown?period=all-months&head=expense");
  });
});
