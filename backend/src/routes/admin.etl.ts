import { FastifyInstance } from "fastify";
import { pool, refreshRollups, withTx } from "../db";
import { z } from "zod";
import {
  saveUploadedFiles,
  runETLTransformation,
  readTransformedTransactions,
  getOutputFiles,
  saveTransactionBackup,
} from "../etl";
import { audit } from "../audit";
import { parse } from "csv-parse/sync";

export const ETLFileKind = z.enum(["expense", "receipt", "income", "collection", "vendor"]);
type ETLFileKindValue = z.infer<typeof ETLFileKind>;

export async function routes(app: FastifyInstance) {
  app.addHook("preHandler", app.auth);
  app.addHook("preHandler", app.requireRole(["admin", "superadmin"]));

  /**
   * Upload ETL files (expense, receipt, income, collection, vendor)
   * POST /admin/etl/upload
   * Multipart form with files
   */
  app.post("/upload", async (req, reply) => {
    const p = req.user;

    try {
      const parts = (req as any).parts();
      const files: { filename: string; buffer: Buffer; kind: ETLFileKindValue }[] = [];

      for await (const part of parts) {
        if (part.type === "file") {
          // Validate field name (should be 'expense', 'receipt', or 'vendor')
          const kind = ETLFileKind.safeParse(part.fieldname);
          if (!kind.success) {
            return reply.code(400).send({
              error: "invalid_file_type",
              message:
                "File type must be 'expense', 'receipt', 'income', 'collection', or 'vendor'",
            });
          }

          const buffer = await part.toBuffer();
          files.push({
            filename: part.filename,
            buffer,
            kind: kind.data,
          });
        }
      }

      if (files.length === 0) {
        return reply
          .code(400)
          .send({ error: "no_files", message: "At least one file must be uploaded" });
      }

      // Save files to input directory
      const { inputFiles, sessionId } = await saveUploadedFiles(files);

      // Run ETL transformation
      const result = await runETLTransformation(inputFiles, sessionId);

      if (!result.success) {
        await audit({
          communityId: p.cid,
          actorUserId: p.sub,
          actorEmail: p.email,
          entity: "import_batch",
          entityId: sessionId,
          action: "import",
          after: {
            sessionId,
            inputFiles,
            error: result.error,
            logs: result.logs,
          },
          ip: req.ip,
          userAgent: req.headers["user-agent"] ?? null,
        });

        return reply.code(400).send({
          success: false,
          sessionId,
          message: result.message,
          error: result.error,
          logs: result.logs,
        });
      }

      // Read the transformed transactions CSV
      const csvBuffer = await readTransformedTransactions(sessionId);
      const csvText = csvBuffer.toString("utf-8");
      const rows = parse(csvText, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
      }) as Array<Record<string, string>>;

      // Create import batch from transformed data
      const importBatch = await pool.query(
        `INSERT INTO import_batches (community_id, filename, kind, uploaded_by, row_count)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [p.cid, "etl-transformed-transactions.csv", "transactions", p.sub, rows.length],
      );

      const importBatchId = importBatch.rows[0].id;

      // Auto-import the transformed transactions
      let inserted = 0,
        failed = 0;
      const transactionBackup = await withTx(async (c) => {
        const replacedDatasets = sourceDatasetsForReplacement(rows, inputFiles);
        const priorRows = await getETLTransactionsForReplacement(c, p.cid);
        const backup = await saveTransactionBackup(sessionId, replacedDatasets, priorRows);
        await replaceAllETLTransactions(c, p.cid);

        for (let i = 0; i < rows.length; i++) {
          const raw = rows[i];
          await c.query("SAVEPOINT row_sp");
          try {
            await c.query(
              `INSERT INTO import_staging (batch_id, row_no, raw_json) VALUES ($1,$2,$3)`,
              [importBatchId, i + 1, raw],
            );

            // Commit the transaction row
            const committed = await commitTransactionRow(c, p.cid, raw);
            await c.query("RELEASE SAVEPOINT row_sp");
            if (committed) inserted++;
          } catch (e: any) {
            failed++;
            await c.query("ROLLBACK TO SAVEPOINT row_sp");
            await c.query("RELEASE SAVEPOINT row_sp");
            try {
              await c.query(
                `INSERT INTO import_staging (batch_id, row_no, raw_json, error)
                 VALUES ($1,$2,$3,$4)
                 ON CONFLICT (batch_id, row_no) DO UPDATE SET error=EXCLUDED.error`,
                [importBatchId, i + 1, raw, String(e?.message ?? e)],
              );
            } catch {
              await c.query(`UPDATE import_staging SET error=$1 WHERE batch_id=$2 AND row_no=$3`, [
                String(e?.message ?? e),
                importBatchId,
                i + 1,
              ]);
            }
          }
        }

        if (failed > 0) {
          throw new Error(
            `Report replacement aborted because ${failed} transaction row(s) failed; previous data was preserved`,
          );
        }

        const incomingRefs = rows.map((row) => String(row.source_ref ?? "").trim()).filter(Boolean);
        const distinctIncomingRefs = [...new Set(incomingRefs)];
        const importedCheck = await c.query(
          `SELECT COUNT(*)::int AS count
           FROM transactions
           WHERE community_id=$1 AND source_ref = ANY($2::text[])`,
          [p.cid, distinctIncomingRefs],
        );
        if (distinctIncomingRefs.length !== rows.length) {
          throw new Error(
            `ETL input contains ${rows.length - distinctIncomingRefs.length} duplicate source reference(s); replacement was rolled back`,
          );
        }
        if (importedCheck.rows[0]?.count !== rows.length) {
          throw new Error(
            `Import reconciliation failed: expected ${rows.length} transaction(s), found ${importedCheck.rows[0]?.count ?? 0}; replacement was rolled back`,
          );
        }

        await c.query(`UPDATE import_batches SET status=$2 WHERE id=$1`, [
          importBatchId,
          failed === 0 ? "committed" : inserted === 0 ? "failed" : "partial",
        ]);

        await audit(
          {
            communityId: p.cid,
            actorUserId: p.sub,
            actorEmail: p.email,
            entity: "import_batch",
            entityId: importBatchId,
            action: "import",
            after: {
              sessionId,
              inputFiles,
              backup,
              importBatchId,
              rows: rows.length,
              inserted,
              failed,
            },
            ip: req.ip,
            userAgent: req.headers["user-agent"] ?? null,
          },
          c,
        );
        return backup;
      });

      await refreshRollups();

      const databaseCounts = await pool.query(
        `SELECT COUNT(*)::int AS database_rows,
                COUNT(*) FILTER (WHERE source='csv')::int AS etl_rows,
                COUNT(*) FILTER (WHERE source IS DISTINCT FROM 'csv')::int AS other_rows
           FROM transactions
          WHERE community_id=$1`,
        [p.cid],
      );

      return reply.send({
        success: true,
        sessionId,
        batchId: importBatchId,
        importBatchId,
        message: transactionBackup
          ? `ETL completed. ${transactionBackup.rowCount} prior transaction row(s) backed up before replacement.`
          : "ETL process completed and transactions imported",
        stats: {
          backup: transactionBackup,
          inputRows: rows.length,
          inputFiles: inputFiles.length,
          outputFiles: result.outputFiles?.length ?? 0,
          transactionsImported: inserted,
          transactionsFailed: failed,
          databaseRows: databaseCounts.rows[0].database_rows,
          etlRows: databaseCounts.rows[0].etl_rows,
          otherRows: databaseCounts.rows[0].other_rows,
        },
        logs: result.logs,
      });
    } catch (error) {
      const err = error as any;
      console.error("ETL upload error:", err);

      return reply.code(500).send({
        error: "etl_error",
        message: "Failed to process ETL upload",
        details: err.message,
      });
    }
  });

  /**
   * Get status of ETL transformations
   * GET /admin/etl/sessions
   */
  app.get("/sessions", async (req) => {
    const p = req.user;

    const { rows } = await pool.query(
      `SELECT
         id,
         id::text AS session_id,
         uploaded_by,
         jsonb_build_array(filename) AS input_files,
         status,
         error AS error_message,
         created_at,
         row_count,
         (SELECT COUNT(*)::int FROM import_staging s WHERE s.batch_id = import_batches.id AND s.error IS NULL) AS committed_rows,
         (SELECT COUNT(*)::int FROM import_staging s WHERE s.batch_id = import_batches.id AND s.error IS NOT NULL AND s.error NOT LIKE 'DUPLICATE:%') AS failed_rows
       FROM import_batches
       WHERE community_id = $1
         AND kind = 'transactions'
         AND filename = 'etl-transformed-transactions.csv'
       ORDER BY created_at DESC
       LIMIT 50`,
      [p.cid],
    );

    return { sessions: rows };
  });

  /**
   * Get ETL session details
   * GET /admin/etl/sessions/:sessionId
   */
  app.get("/sessions/:sessionId", async (req) => {
    const p = req.user;
    const { sessionId } = z.object({ sessionId: z.string() }).parse(req.params);

    const { rows } = await pool.query(
      `SELECT
         id,
         id::text AS session_id,
         uploaded_by,
         jsonb_build_array(filename) AS input_files,
         status,
         error AS error_message,
         created_at
       FROM import_batches
       WHERE community_id = $1
         AND id = $2::uuid
         AND kind = 'transactions'
         AND filename = 'etl-transformed-transactions.csv'`,
      [p.cid, sessionId],
    );

    if (rows.length === 0) {
      return { error: "not_found" };
    }

    return { session: rows[0] };
  });

  /**
   * Get available output files
   * GET /admin/etl/output-files
   */
  app.get("/output-files", async (req) => {
    try {
      const files = await getOutputFiles();
      return { files };
    } catch (error) {
      return {
        files: [],
        error: "Failed to read output files",
      };
    }
  });
}

export function sourceDatasetForFilename(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, "");
  return base
    .replace(/_(expense|receipt|income|collection|vendor)_\d+$/i, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

export function sourceDatasetsForReplacement(
  rows: Array<{ source_dataset?: unknown }>,
  inputFiles: string[] = [],
): string[] {
  return [
    ...new Set(
      [
        ...rows.map((row) => String(row.source_dataset ?? "").trim()),
        ...inputFiles.map(sourceDatasetForFilename),
      ].filter((dataset) => /^[a-z0-9-]+$/.test(dataset)),
    ),
  ];
}

type ReplacementRow = {
  date?: unknown;
  head?: unknown;
  category?: unknown;
  vendor?: unknown;
  line_item?: unknown;
  amount?: unknown;
  source_dataset?: unknown;
  source_ref?: unknown;
};

export function naturalKeysForRows(rows: ReplacementRow[]) {
  return rows
    .filter((row) => row.date && row.head && row.category && row.line_item)
    .map((row) => ({
      date: String(row.date),
      head: String(row.head),
      category: String(row.category),
      vendor: String(row.vendor ?? ""),
      line_item: String(row.line_item),
    }));
}

export function legacyRefsForRows(rows: ReplacementRow[]): string[] {
  return [
    ...new Set(
      rows.flatMap((row) => {
        const sourceRef = String(row.source_ref ?? "").trim();
        const refs = sourceRef.startsWith("ETL|")
          ? [sourceRef.slice(sourceRef.indexOf("|", 4) + 1)]
          : [];
        if (row.date && row.category && row.line_item && row.amount !== undefined) {
          refs.push(
            [
              String(row.date),
              String(row.category),
              String(row.vendor ?? ""),
              String(row.line_item),
              String(row.amount),
            ].join("|"),
          );
        }
        return refs.filter(Boolean);
      }),
    ),
  ];
}

export async function getTransactionsForReplacement(
  c: { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> },
  communityId: string,
  sourceDatasets: string[],
  incomingRows: ReplacementRow[] = [],
): Promise<unknown[]> {
  if (sourceDatasets.length === 0 && incomingRows.length === 0) return [];
  const legacyRefs = legacyRefsForRows(incomingRows);
  const naturalKeys = naturalKeysForRows(incomingRows);
  const result = await c.query(
    `SELECT t.id, t.txn_date, t.period_month, h.kind AS head, c.name AS category,
            v.name AS vendor, v.kind AS vendor_kind, li.name AS line_item,
            t.amount_paise, t.direction, t.source, t.source_ref, t.flat_id
     FROM transactions t
     JOIN heads h ON h.id=t.head_id
     JOIN categories c ON c.id=t.category_id
     LEFT JOIN vendors v ON v.id=t.vendor_id
     LEFT JOIN line_items li ON li.id=t.line_item_id
     WHERE t.community_id=$1
       AND (
         t.source_ref LIKE ANY($2::text[])
         OR t.source_ref = ANY($3::text[])
         OR EXISTS (
           SELECT 1 FROM jsonb_to_recordset($4::jsonb) incoming(date date, head text, category text, vendor text, line_item text)
           WHERE t.txn_date=incoming.date
             AND h.kind::text=incoming.head
             AND c.name=incoming.category
             AND COALESCE(v.name, '')=incoming.vendor
             AND li.name=incoming.line_item
         )
       )
     ORDER BY t.txn_date, t.id`,
    [
      communityId,
      sourceDatasets.map((dataset) => `ETL|${dataset}|%`),
      legacyRefs,
      JSON.stringify(naturalKeys),
    ],
  );
  return result.rows;
}

export async function getETLTransactionsForReplacement(
  c: { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> },
  communityId: string,
): Promise<unknown[]> {
  const result = await c.query(
    `SELECT t.id, t.txn_date, t.period_month, h.kind AS head, c.name AS category,
            v.name AS vendor, v.kind AS vendor_kind, li.name AS line_item,
            t.amount_paise, t.direction, t.source, t.source_ref, t.flat_id
     FROM transactions t
     JOIN heads h ON h.id=t.head_id
     JOIN categories c ON c.id=t.category_id
     LEFT JOIN vendors v ON v.id=t.vendor_id
     LEFT JOIN line_items li ON li.id=t.line_item_id
     WHERE t.community_id=$1 AND t.source='csv'
     ORDER BY t.txn_date, t.id`,
    [communityId],
  );
  return result.rows;
}

export async function replaceAllETLTransactions(
  c: { query: (sql: string, params: unknown[]) => Promise<{ rowCount?: number }> },
  communityId: string,
): Promise<number> {
  const result = await c.query(
    `DELETE FROM transactions
     WHERE community_id=$1 AND source='csv'`,
    [communityId],
  );
  return result.rowCount ?? 0;
}

export async function replaceSourceDatasets(
  c: { query: (sql: string, params: unknown[]) => Promise<unknown> },
  communityId: string,
  rows: ReplacementRow[],
): Promise<string[]> {
  const sourceDatasets = sourceDatasetsForReplacement(rows);

  for (const sourceDataset of sourceDatasets) {
    await c.query(
      `DELETE FROM transactions
       WHERE community_id=$1 AND source_ref LIKE $2`,
      [communityId, `ETL|${sourceDataset}|%`],
    );
  }

  const legacyRefs = legacyRefsForRows(rows);
  if (legacyRefs.length > 0) {
    await c.query(
      `DELETE FROM transactions
       WHERE community_id=$1 AND source_ref = ANY($2::text[])`,
      [communityId, legacyRefs],
    );
  }

  const naturalKeys = naturalKeysForRows(rows);
  if (naturalKeys.length > 0) {
    await c.query(
      `DELETE FROM transactions t
       USING heads h, categories c
       WHERE t.community_id=$1
         AND h.id=t.head_id AND c.id=t.category_id
         AND EXISTS (
           SELECT 1 FROM jsonb_to_recordset($2::jsonb) incoming(date date, head text, category text, vendor text, line_item text)
           WHERE t.txn_date=incoming.date
             AND h.kind::text=incoming.head
             AND c.name=incoming.category
             AND COALESCE((SELECT name FROM vendors WHERE id=t.vendor_id), '')=incoming.vendor
             AND (SELECT name FROM line_items WHERE id=t.line_item_id)=incoming.line_item
         )`,
      [communityId, JSON.stringify(naturalKeys)],
    );
  }

  return sourceDatasets;
}

/**
 * Helper function to commit a transaction row
 * Mirrors the logic from admin.imports.ts
 */
async function commitTransactionRow(c: any, communityId: string, r: any): Promise<boolean> {
  // Expected columns: date, head (income|expense), category, vendor?, line_item?, amount, direction (C|D), flat_code?
  const head = await upsert(
    c,
    `INSERT INTO heads (community_id, kind, name) VALUES ($1,$2,$3)
     ON CONFLICT (community_id, kind, name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
    [
      communityId,
      r.head,
      r.head_name || r.category_head || (r.direction === "C" ? "Income" : "Expense"),
    ],
  );

  const cat = await upsert(
    c,
    `INSERT INTO categories (head_id, name) VALUES ($1,$2)
     ON CONFLICT (head_id, name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
    [head, r.category],
  );

  let vendorId: string | null = null;
  const vendorName = (r.vendor ?? "").trim();
  const vendorKind = (r.vendor_kind ?? "individual").toString().toLowerCase().trim();
  if (vendorName) {
    vendorId = await upsert(
      c,
      `INSERT INTO vendors (community_id, name, kind)
       VALUES ($1,$2,COALESCE($3::vendor_kind,'company'::vendor_kind))
       ON CONFLICT (community_id, name) DO UPDATE SET kind=EXCLUDED.kind RETURNING id`,
      [communityId, vendorName, vendorKind === "company" ? "company" : "individual"],
    );
  }

  const period = String(r.date).slice(0, 7) + "-01";
  let lineItemId: string | null = null;
  if (r.line_item) {
    lineItemId = await upsert(
      c,
      `INSERT INTO line_items (category_id, vendor_id, name, first_seen_month, last_seen_month)
       VALUES ($1,$2,$3,$4,$4)
       ON CONFLICT (category_id, COALESCE(vendor_id,'00000000-0000-0000-0000-000000000000'::uuid), name)
       DO UPDATE SET last_seen_month = GREATEST(line_items.last_seen_month, EXCLUDED.last_seen_month)
       RETURNING id`,
      [cat, vendorId, r.line_item, period],
    );
  }

  let flatId: string | null = null;
  if (r.flat_code) {
    const f = await c.query(`SELECT id FROM flats WHERE community_id=$1 AND code=$2`, [
      communityId,
      r.flat_code,
    ]);
    if (f.rows.length > 0) flatId = f.rows[0].id;
  }

  const amountPaise = Math.round(Number(r.amount) * 100);
  const direction = String(r.direction ?? "D")
    .toUpperCase()
    .trim();

  if (
    r.head === "reference" &&
    String(r.source_ref ?? "").includes("|INCOME-ANALYSIS|") &&
    lineItemId
  ) {
    await c.query(
      `DELETE FROM transactions
       WHERE community_id=$1 AND period_month=$2
         AND head_id=$3 AND category_id=$4 AND line_item_id=$5`,
      [communityId, period, head, cat, lineItemId],
    );
  }

  // Use the source_ref from transform.py if present; it is already unique per row.
  const sourceRef =
    (r.source_ref ?? "").trim() ||
    `${r.date}|${r.category}|${vendorName}|${r.line_item ?? ""}|${r.amount}`;

  const result = await c.query(
    `INSERT INTO transactions
     (community_id, txn_date, period_month, head_id, category_id, vendor_id, line_item_id,
      flat_id, amount_paise, direction, source, source_ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'csv',$11)
     ON CONFLICT (source, source_ref) DO UPDATE
     SET txn_date=EXCLUDED.txn_date,
         period_month=EXCLUDED.period_month,
         amount_paise=EXCLUDED.amount_paise,
         direction=EXCLUDED.direction,
         flat_id=EXCLUDED.flat_id
     RETURNING (xmax = 0) AS inserted`,
    [
      communityId,
      r.date,
      period,
      head,
      cat,
      vendorId,
      lineItemId,
      flatId,
      amountPaise,
      direction,
      sourceRef,
    ],
  );
  return result.rows[0]?.inserted === true;
}

/**
 * Helper to insert or update and return ID
 */
async function upsert(c: any, query: string, params: any[]): Promise<string> {
  const result = await c.query(query, params);
  return result.rows[0].id;
}
