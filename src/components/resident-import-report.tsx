import { AlertTriangle, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type ResidentImportReportData = {
  filename: string;
  batchId: string;
  inserted: number;
  updated: number;
  flatsCreated: number;
  existingUsersSynced: number;
  summary: {
    sourceRows: number;
    accepted: number;
    invalid: number;
    duplicates: number;
    errors: string[];
  };
};

export function ResidentImportReport({
  result,
  onClose,
}: {
  result: ResidentImportReportData | null;
  onClose: () => void;
}) {
  if (!result) return null;
  const rejected = result.summary.invalid + result.summary.duplicates;

  function downloadReport() {
    const text = [
      `Resident import report`,
      `Workbook: ${result.filename}`,
      `Batch ID: ${result.batchId}`,
      `Source rows: ${result.summary.sourceRows}`,
      `Accepted unique residents: ${result.summary.accepted}`,
      `New residents: ${result.inserted}`,
      `Updated residents: ${result.updated}`,
      `Flat mappings created: ${result.flatsCreated}`,
      `Invalid rows: ${result.summary.invalid}`,
      `Duplicate email rows: ${result.summary.duplicates}`,
      ``,
      `Rows requiring review:`,
      ...(result.summary.errors.length ? result.summary.errors.map((error, index) => `${index + 1}. ${error}`) : ["None"]),
      ``,
      `Note: For duplicate emails, the first occurrence remains the resident login. Every valid flat mapping is still imported.`,
    ].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${result.filename.replace(/\.xlsx$/i, "")}-resident-import-errors.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {rejected > 0 && <AlertTriangle className="h-5 w-5 text-amber-600" />}
            Resident import report
          </DialogTitle>
          <DialogDescription className="break-words">
            {result.filename}: {result.inserted} new residents, {result.updated} updated, and {rejected} rows requiring review.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Metric label="Source rows" value={result.summary.sourceRows} />
          <Metric label="Accepted" value={result.summary.accepted} />
          <Metric label="Invalid" value={result.summary.invalid} tone="rose" />
          <Metric label="Duplicates" value={result.summary.duplicates} tone="amber" />
        </div>

        <div className="rounded-lg border bg-muted/30">
          <div className="border-b px-3 py-2 text-sm font-medium">Validation details</div>
          <ol className="max-h-72 list-decimal overflow-auto space-y-2 px-7 py-3 text-sm leading-5">
            {result.summary.errors.length ? result.summary.errors.map((error, index) => (
              <li key={`${index}-${error}`} className="break-words pl-1">{error}</li>
            )) : <li className="list-none text-muted-foreground">No rows require review.</li>}
          </ol>
        </div>

        <p className="text-xs text-muted-foreground">
          Duplicate email rows are not separate login accounts. The first occurrence is retained for login, while valid flat mappings from duplicate rows are still imported.
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={downloadReport} disabled={!result.summary.errors.length}>
            <Download className="mr-2 h-4 w-4" /> Download text report
          </Button>
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone?: "amber" | "rose" }) {
  return (
    <div className="rounded-lg border p-3 text-center">
      <div className={`text-xl font-semibold ${tone === "rose" ? "text-rose-600" : tone === "amber" ? "text-amber-600" : ""}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}
