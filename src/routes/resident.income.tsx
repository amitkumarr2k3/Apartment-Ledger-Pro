import { createFileRoute } from "@tanstack/react-router";
import { PortalShell, usePeriod } from "@/components/portal-shell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Link } from "@tanstack/react-router";
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, LabelList, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, Legend } from "recharts";
import { SmartTooltipContent, getTooltipTrigger } from "@/components/smart-tooltip";
import { ProcurementInfo } from "@/components/procurement-info";
import { inr, categoryMonthly, total, sumMonthly } from "@/lib/finance-mock";
import { useIncomeTree, useExpenseTree, useWidgetVisibility } from "@/lib/hooks";
import { buildResidentMonthlyTotals, summarizeResidentFinancials, getDefaulterPendingReceivables, getMaintenanceMonthly, getMaintenanceMonthlyForDefaulterGap, getExpectedMaintenanceTotal } from "@/lib/resident-financials";
import { filterReportableIncomeCategories, isMaintenanceOutstandingCategory } from "@/lib/income-utils";

export const Route = createFileRoute("/resident/income")({
  component: Page,
  head: () => ({ meta: [{ title: "Resident · Income Visibility" }] }),
});

const COLORS = ["var(--color-chart-1)", "var(--color-chart-2)", "var(--color-chart-3)", "var(--color-chart-4)", "var(--color-chart-5)"];

function Page() {
  return (
    <PortalShell title="Income visibility" persona="resident">
      <Inner />
    </PortalShell>
  );
}

function Inner() {
  const { isWidgetVisible } = useWidgetVisibility("resident.income");
  const { data: incomeTree = [] } = useIncomeTree();
  const { data: expenseTree = [] } = useExpenseTree();
  const residentMonthlyTotals = buildResidentMonthlyTotals(incomeTree || [], expenseTree || []);
  const { sliceMonthly, labels, view } = usePeriod();
  const reportableIncomeTree = filterReportableIncomeCategories(incomeTree);
  const outstandingIncomeTree = incomeTree.filter((c) => isMaintenanceOutstandingCategory(c.name));
  const rows = reportableIncomeTree
    .map((c) => ({ name: c.name, value: total(sliceMonthly(categoryMonthly(c))) }))
    .sort((a, b) => b.value - a.value);
  const financials = summarizeResidentFinancials(sliceMonthly(residentMonthlyTotals));
  const totalIncome = financials.income;
  const totalExpense = financials.expense;
  const spentRatio = totalIncome ? (totalExpense / totalIncome) * 100 : 0;
  const maintenanceRow = rows.find((r) => r.name.toLowerCase().includes("maintenance"));
  const maintenanceValue = maintenanceRow?.value ?? 0;
  const maintenancePct = totalIncome ? (maintenanceValue / totalIncome) * 100 : 0;
  const otherIncomeRows = rows
    .filter((r) => !r.name.toLowerCase().includes("maintenance"))
    .map((r) => ({
      ...r,
      pct: totalIncome ? +((r.value / totalIncome) * 100).toFixed(1) : 0,
    }));
  const otherIncomeTotal = otherIncomeRows.reduce((sum, r) => sum + r.value, 0);

  const monthlyIncome = sliceMonthly(
    sumMonthly(reportableIncomeTree.flatMap((c) => c.vendors.flatMap((v) => v.items.map((i) => i.monthly)))),
  );
  const maintenanceMonthly = sliceMonthly(
    sumMonthly(
      reportableIncomeTree
        .filter((c) => c.name.toLowerCase().includes("maintenance"))
        .flatMap((c) => c.vendors.flatMap((v) => v.items.map((i) => i.monthly))),
    ),
  );
  const outstandingMonthly = getMaintenanceMonthlyForDefaulterGap(incomeTree, labels.length);
  // Expected Collection target line -- same per-sqft rate x fixed area
  // formula used by Overview\u2019s / Cashflow Health\u2019s Expected Collection.
  // EXPECTED COLLECTION -- now supplied DIRECTLY via CSV (head=reference,
  // category="Expected Collection Reference") instead of rate x fixed area.
  const isExpectedCollectionReference = (name: string) => /expected collection reference/i.test(name || "");
  const expectedCollectionCategory = incomeTree.find((c) => isExpectedCollectionReference(c.name));
  const expectedCollectionByMonth = expectedCollectionCategory ? sliceMonthly(categoryMonthly(expectedCollectionCategory)) : [];
  // ---- OLD calculation (rate x fixed area) -- kept for easy rollback ----
  // const isMaintenanceRateReference = (name: string) => /maintenance rate reference/i.test(name || "");
  // const TOTAL_SQFT = 701591;
  // const rateCategory = incomeTree.find((c) => isMaintenanceRateReference(c.name));
  // const rateMonthly = rateCategory ? sliceMonthly(categoryMonthly(rateCategory)) : [];
  const monthlyMaintenanceData = labels.map((m, i) => {
    const collected = maintenanceMonthly[i] ?? 0;
    const outstanding = Math.max(0, outstandingMonthly[i] ?? 0);
    const totalMaintenance = collected + outstanding;
    const expectedCollection = expectedCollectionByMonth[i] ?? 0;
    // const expectedCollection = ((rateMonthly[i] ?? 0) / 100) * TOTAL_SQFT; // OLD
    return {
      month: m,
      collected,
      outstanding,
      totalMaintenance,
      expectedCollection,
      recoveryPct: totalMaintenance > 0 ? +((collected / totalMaintenance) * 100).toFixed(1) : 0,
    };
  });
  const totalMaintenanceCollected = total(getMaintenanceMonthly(incomeTree));
  const totalExpectedCollection = getExpectedMaintenanceTotal(incomeTree);
  const totalOutstanding = getDefaulterPendingReceivables(totalExpectedCollection, totalMaintenanceCollected);
  const maintenanceRecoveryRate = totalExpectedCollection > 0
    ? Math.min(100, (totalMaintenanceCollected / totalExpectedCollection) * 100)
    : 0;

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-3 items-start">
        {/* income sources */}
        {isWidgetVisible("income.sourcesBreakdown") && <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Income sources</CardTitle>
            <CardDescription>Maintenance separated out, remaining income sorted by contribution</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex min-w-0 items-center gap-2">
            <Link
              to="/resident/drilldown"
              search={(((prev: any) => ({ ...prev, head: "income", category: "Maintenance Collections", vendor: undefined, line: undefined })) as any)}
              className="flex min-w-0 flex-1 items-center justify-between gap-2 p-3 rounded-md bg-cyan-500/5 border border-cyan-500/20 hover:bg-cyan-500/10 transition-colors"
            >
              <div className="min-w-0">
                <div className="break-words text-sm font-medium">Maintenance Collections</div>
                <div className="text-xs text-muted-foreground">Maintenance contribution · {maintenancePct.toFixed(1)}% of total received income (Maintenance ÷ Total Income × 100)</div>
              </div>
              <span className="shrink-0 font-mono text-sm">{inr(maintenanceValue)}</span>
            </Link>
            <ProcurementInfo name="Maintenance Collections" persona="resident" />
            </div>

            {otherIncomeRows.length > 0 && (
              <>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="font-medium uppercase tracking-wider">Other income</span>
                  <span className="font-mono">{inr(otherIncomeTotal)}</span>
                </div>
                <ResponsiveContainer width="100%" height={Math.max(180, otherIncomeRows.length * 38)}>
                  <BarChart data={otherIncomeRows} layout="vertical" margin={{ left: 8, right: 44, top: 4, bottom: 4 }}>
                    <CartesianGrid horizontal={false} strokeDasharray="3 3" opacity={0.3} />
                    <XAxis type="number" hide />
                    <YAxis type="category" dataKey="name" width={110} fontSize={11} />
                   {/* <Tooltip trigger={getTooltipTrigger()} cursor={{ fill: "var(--color-muted)", opacity: 0.35 }} content={<SmartTooltipContent labelPrefix="Income" valueFormatter={(v) => inr(v)} />} />*/}
                    <Tooltip trigger={getTooltipTrigger()} cursor={{ fill: "var(--color-muted)", opacity: 0.35 }} content={<SmartTooltipContent labelPrefix="Income" valueFormatter={(v) => inr(Number(v))} />} />
                    <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                      {otherIncomeRows.map((r, i) => <Cell key={r.name} fill={COLORS[i % COLORS.length]} />)}
                      <LabelList dataKey="pct" position="right" formatter={(v: number) => `${v}%`} style={{ fontSize: 11 }} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {otherIncomeRows.map((r) => (
                    <span key={r.name} className="inline-flex min-w-0 items-center gap-1">
                      <span className="min-w-0 break-words">{r.name}</span>
                      <ProcurementInfo name={r.name} persona="resident" />
                    </span>
                  ))}
                </div>
              </>
            )}
          </CardContent>
        </Card>}

        {/* expense / income */}
        {isWidgetVisible("income.expenseRatio") && <Card>
          <CardHeader>
            <CardTitle className="text-base">Expense / Total Income</CardTitle>
            <CardDescription>Total expense ÷ all reportable income × 100</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div>
              <div className="text-3xl font-mono">{spentRatio.toFixed(1)}%</div>
              <div className="text-xs text-muted-foreground">Share of all received income used for expenses — Expense ÷ Total Income × 100</div>
            </div>
            <div className="text-sm space-y-1">
              <div className="flex justify-between"><span className="text-muted-foreground">Total income</span><span className="font-mono">{inr(totalIncome)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Total expense</span><span className="font-mono">{inr(totalExpense)}</span></div>
              <div className="flex justify-between border-t border-border pt-1 mt-1"><span>{totalIncome >= totalExpense ? "Surplus" : "Deficit"}</span><span className="font-mono">{inr(Math.abs(totalIncome - totalExpense))}</span></div>
            </div>
          </CardContent>
        </Card>}
      </div>

      {/* Maintenance-only chart: actual Maintenance Charge receipts compared
          with the Expected Collection Reference. It is intentionally separate
          from Cashflow Health's all-income-versus-all-expense chart. */}
      {isWidgetVisible("income.collectedVsUnpaid") && <Card>
        <CardHeader>
          <CardTitle className="text-base">Maintenance collection vs expected target</CardTitle>
          <CardDescription>Maintenance Charge receipts compared with the Expected Collection Reference: collected ÷ expected × 100. Unlike Expense / Income, this measures collection performance only—not spending.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isWidgetVisible("income.collectedVsUnpaid") && <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-md border border-border p-3">
              <div className="text-xs text-muted-foreground uppercase tracking-wider">Collected maintenance · All-time</div>
              <div className="text-xl font-mono">{inr(totalMaintenanceCollected)}</div>
            </div>
            <div className="rounded-md border border-border p-3">
              <div className="text-xs text-muted-foreground uppercase tracking-wider">Defaulter Pending Receivables · All-time</div>
              <div className="text-xl font-mono">{inr(totalOutstanding)}</div>
            </div>
            <div className="rounded-md border border-border p-3">
              <div className="text-xs text-muted-foreground uppercase tracking-wider">Collection rate · All-time</div>
              <div className="text-xl font-mono">{maintenanceRecoveryRate.toFixed(1)}%</div>
            </div>
          </div>}

          {view === "chart" ? (
            <div>
              <div className="text-sm font-medium mb-1">Collected Maintenance vs Expected Collection</div>
              <div className="text-xs text-muted-foreground mb-2">Maintenance Charge receipts for each month compared only with the maintenance collection target</div>
              <ResponsiveContainer width="100%" height={280}>
                <ComposedChart data={monthlyMaintenanceData}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                  <XAxis dataKey="month" fontSize={11} />
                  <YAxis tickFormatter={(v) => "\u20B9" + (v / 1000).toFixed(0) + "k"} fontSize={11} />
                  <Tooltip trigger={getTooltipTrigger()} cursor={{ fill: "var(--color-muted)", opacity: 0.35 }} content={<SmartTooltipContent labelPrefix="Month" valueFormatter={(v) => inr(v)} />} />
                  <Legend />
                  <Bar dataKey="collected" name="Collected Maintenance" fill="var(--color-chart-2)" radius={[4, 4, 0, 0]} />
                  <Line type="monotone" dataKey="expectedCollection" name="Expected Collection" stroke="var(--color-chart-4, #a855f7)" strokeWidth={2} strokeDasharray="4 2" dot={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-md border border-border overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40">
                    <tr>
                      <th className="text-left p-2">Month</th>
                      <th className="text-right p-2">Collected Maintenance</th>
                      <th className="text-right p-2">Expected Collection</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyMaintenanceData.map((m) => (
                      <tr key={m.month} className="border-t border-border">
                        <td className="p-2">{m.month}</td>
                        <td className="p-2 text-right font-mono">{inr(m.collected)}</td>
                        <td className="p-2 text-right font-mono">{inr(m.expectedCollection)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>}
    </>
  );
}
