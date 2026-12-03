import { test, expect, mockApi, signIn } from "./fixtures";

async function options(page: import("@playwright/test").Page) {
  const period = page.getByRole("combobox").first();
  await period.click();
  return page.getByRole("option").allTextContents();
}

test("resident sees only all months and current fiscal year", async ({ page }) => {
  await signIn(page, "resident");
  await mockApi(page);
  await page.goto("/resident/overview");
  expect(await options(page)).toEqual([
    "All available months",
    expect.stringMatching(/^FY \d{4}-\d{2}$/),
  ]);
});

for (const role of ["admin", "superadmin"] as const) {
  test(`${role} sees every reporting period`, async ({ page }) => {
    await signIn(page, role);
    await mockApi(page);
    await page.goto("/resident/overview");
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    expect(await options(page)).toEqual([
      "All available months",
      "Previous month",
      "Last 3 months",
      "Last 6 months",
      "Last 12 months",
      expect.stringMatching(/^FY \d{4}-\d{2}$/),
      expect.stringMatching(/^FY \d{4}-\d{2}$/),
    ]);
  });
}
