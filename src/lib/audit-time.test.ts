import { describe, expect, it } from "vitest";
import { formatAuditTimestamp } from "../routes/admin.audit";

describe("audit timestamp IST formatting", () => {
  it("converts a UTC instant to Indian Standard Time", () => {
    expect(formatAuditTimestamp("2026-11-29T10:30:00.000Z")).toContain("29/11/2026, 16:00:00 IST");
  });

  it("preserves invalid values instead of producing an invalid date", () => {
    expect(formatAuditTimestamp("not-a-date")).toBe("not-a-date");
  });
});
