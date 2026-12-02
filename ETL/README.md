# RWA Finance Transformer

Convert monthly Expense Analysis and Receipt Analysis sheets into transaction format.

---

## Features

- Supports multiple expense files
- Supports multiple receipt files
- Supports Collection & SQFT reports
- Configuration driven mapping
- Generates consolidated output
- Generates unmapped report

---

## Input Files

Place all files inside:

input/

Examples:

Expense-analysis-2025-2026.xls
Expense-analysis-2026-2027.xls

Receipt-analysis-2025-2026.xls
Receipt-analysis-2026-2027.xls
IncomeAnalysisFY2025-26.xls
IncomeAnalysisFY2026-27.xls
Collection & SQFT Report as of Nov26.xlsx

---

## Run

Install dependencies

pip install -r requirements.txt

Execute

python transform.py

Run the regression suite from the repository root:

python -m unittest ETL.test_transform -v

The integration tests copy the available current and backup Excel reports into temporary directories, run the real transformer, and verify mappings, aliases, vendor exclusions, reprocessing, CSV/Excel parity, invalid vendor reports, zero-value filtering, and deterministic output. Source input files and mapping configuration are never modified by the tests.

When ETL runs on Windows and `transactions.xlsx` or `transactions.csv` is open in Excel, the matching workbook is closed without saving before output replacement. Other Excel workbooks are not closed. In container/VM deployments this local Windows integration is unavailable, but atomic output replacement is still used.

The current calendar month is deliberately excluded from generated transactions and is processed when that month has closed. Re-uploading a report first writes a JSON snapshot of the previous rows to `backups/transactions/` (the directory is created automatically), then replaces the previously imported rows from the same stable source dataset. Rows removed from the new report are removed from the database, while other input reports remain untouched. The UI reports the backup path and backed-up row count after import.

---

## Output

Generated under

output/

Files:

transactions.xlsx
transactions.csv
unmapped_items.csv

---

## Mapping Configuration

Edit:

config/mapping.yaml

### Expense Category Example

expense_categories:

Utilities: - BESCOM A Block - BESCOM B Block

### Income Category Example

income_categories:

Facility Rental: - AV room

---

## Vendor Configuration

vendors:

AV room:
vendor: Residents
vendor_kind: individual

---

## Defaults

If no mapping found:

category = Uncategorized

vendor = Individual

vendor_kind = individual

---

## Collection and SQFT Rules

Income Analysis workbooks replace `Expected Collection` for overlapping months. This is configured separately under `report_line_item_aliases`; for `income_analysis`, `Maintenance Charge` maps to `Expected Collection` without changing the receipt-report mapping for actual maintenance income.

Collection workbooks are detected by `Collection` or `SQFT` in the filename.
Supported ledger mappings include:

- Per Sqft Rate -> Cost Per Sqft x100
- Actual Collection -> Maintenance Charge
- Maintenance Deficit -> Current Month Unpaid Maintenance
- Creche, Creaatio, Laundry Pro -> Commercial Income
- Previous Arrears Brought Forward
- Expected Collection
- Corpus Fund Balance (Accumulated)

Collection records use `head = income` or `head = reference`, with `direction = C`.

---

## Rules Applied

Expenses

head = expense
direction = D

Income

head = income
direction = C

Date

1st day of month

Examples:

April 2026 → 2026-04-01

January 2027 → 2027-01-01

---

## Continuous Improvement

After every run check:

unmapped_items.csv

Add those ledgers in:

config/mapping.yaml

for better categorization and vendor identification.
