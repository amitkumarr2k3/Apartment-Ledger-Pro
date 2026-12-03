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

test("ETL uploads a multipart request through the same-origin API path", async ({ page }) => {
  await signIn(page, "superadmin");
  await mockApi(page);
  let receivedMethod = "";
  let receivedPath = "";
  let receivedContentType = "";
  let receivedBody = Buffer.alloc(0);

  await page.route("**/api/admin/etl/upload", async (route) => {
    const request = route.request();
    receivedMethod = request.method();
    receivedPath = new URL(request.url()).pathname;
    receivedContentType = request.headers()["content-type"] ?? "";
    receivedBody = request.postDataBuffer() ?? Buffer.alloc(0);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        sessionId: "browser-multipart-test",
        stats: {
          inputRows: 1,
          transactionsImported: 1,
          transactionsFailed: 0,
          databaseRows: 1,
          etlRows: 1,
          otherRows: 0,
        },
      }),
    });
  });

  await page.goto("/admin/etl");
  await page.getByRole("button", { name: "income", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "IncomeAnalysisFY2026-27.xls",
    mimeType: "application/vnd.ms-excel",
    buffer: Buffer.from("income analysis"),
  });
  await page.getByRole("button", { name: "Start ETL Process" }).click();

  await expect(page.getByText("ETL Process Successful")).toBeVisible();
  expect(receivedMethod).toBe("POST");
  expect(receivedPath).toBe("/api/admin/etl/upload");
  expect(receivedContentType).toContain("multipart/form-data");
  expect(receivedBody.toString()).toContain('name="income"');
  expect(receivedBody.toString()).toContain("IncomeAnalysisFY2026-27.xls");
});
