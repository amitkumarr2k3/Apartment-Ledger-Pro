import { test, expect, mockApi, signIn } from "./fixtures";

test("admin can select Income Analysis as a separate ETL upload type", async ({ page }) => {
  await signIn(page, "superadmin");
  await mockApi(page);
  await page.goto("/admin/etl");

  const incomeButton = page.getByRole("button", { name: "income", exact: true });
  await expect(incomeButton).toBeEnabled();
  await incomeButton.dispatchEvent("click");
  await expect(page.getByText("Upload income file (CSV or Excel)")).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({
    name: "IncomeAnalysisFY2026-27.xls",
    mimeType: "application/vnd.ms-excel",
    buffer: Buffer.from("income analysis"),
  });

  await expect(page.getByText("IncomeAnalysisFY2026-27.xls", { exact: true })).toBeVisible();
  await expect(page.getByText("Type: income", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start ETL Process" })).toBeEnabled();
  await expect(page.getByText("Income Files", { exact: true })).toBeVisible();
  await expect(page.getByText("Income analysis reports", { exact: true })).toBeVisible();
});
