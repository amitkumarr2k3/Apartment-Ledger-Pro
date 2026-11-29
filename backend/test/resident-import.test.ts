import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { normalizeResidentRows } from "../scripts/import-residents";

describe("resident workbook import", () => {
  it("normalizes headers, rich-text emails, casing, invalid rows, and duplicates", () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Sheet1");
    sheet.addRow(["Sl. No.", "Unit No", "Owners Name", "Email ID 1"]);
    sheet.addRow([1, "A101", "Alice Resident", { richText: [{ text: "Alice@Example.com\u200b" }] }]);
    sheet.addRow([2, "A102", "Duplicate Resident", "alice@example.com"]);
    sheet.addRow([3, "A103", "Invalid Resident", "not-an-email"]);

    const result = normalizeResidentRows(sheet);

    expect(result.residents).toEqual([
      { rowNumber: 2, email: "alice@example.com", name: "Alice Resident", flatCode: "A101" },
    ]);
    expect(result.flatMappings).toHaveLength(2);
    expect(result.summary).toMatchObject({ sourceRows: 3, accepted: 1, invalid: 1, duplicates: 1 });
  });
});
