import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("resident dashboard filter navigation", () => {
  const overview = readFileSync(resolve(process.cwd(), "src/routes/resident.overview.tsx"), "utf8");

  it("preserves period on all chart click-through URLs", () => {
    const navigations = [...overview.matchAll(/window\.location\.href\s*=\s*`([^`]+)`/g)].map((match) => match[1]);
    expect(navigations).toHaveLength(3);
    navigations.forEach((url) => {
      expect(url).toContain("/resident/drilldown?");
      expect(url).toContain("period=${encodeURIComponent(periodValue)}");
    });
  });

  it("preserves previous search state on card and number-view links", () => {
    const links = [...overview.matchAll(/<Link[\s\S]*?search=\{\(\(\(prev: any\) =>/g)].length;
    expect(links).toBeGreaterThanOrEqual(3);
  });
});
