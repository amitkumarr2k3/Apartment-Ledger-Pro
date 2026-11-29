import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { Client } from "pg";
import { z } from "zod";

const Email = z.string().trim().email();

export type ResidentCandidate = {
  rowNumber: number;
  email: string;
  name: string | null;
  flatCode: string | null;
};

export type ImportSummary = {
  sourceRows: number;
  accepted: number;
  invalid: number;
  duplicates: number;
  errors: string[];
};

function cleanText(value: ExcelJS.CellValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return cleanText(value.richText.map((part) => part.text).join("") as ExcelJS.CellValue);
    }
    if ("text" in value) return cleanText(value.text as ExcelJS.CellValue);
    if ("result" in value) return cleanText(value.result as ExcelJS.CellValue);
  }
  return String(value).replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim();
}

function normalizeHeader(value: ExcelJS.CellValue | undefined): string {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function columnIndex(headers: ExcelJS.CellValue[], aliases: string[]): number {
  const accepted = new Set(aliases.map((value) => value.toLowerCase().replace(/[^a-z0-9]/g, "")));
  return headers.findIndex((value) => accepted.has(normalizeHeader(value)));
}

export function normalizeResidentRows(worksheet: ExcelJS.Worksheet): {
  residents: ResidentCandidate[];
  flatMappings: ResidentCandidate[];
  summary: ImportSummary;
} {
  const headerRow = worksheet.getRow(1);
  const headers = Array.from({ length: worksheet.columnCount }, (_, index) => headerRow.getCell(index + 1).value);
  const emailColumn = columnIndex(headers, ["email", "email id", "email id 1", "resident email"]);
  const nameColumn = columnIndex(headers, ["name", "owner", "owners", "owners name", "resident name"]);
  const flatColumn = columnIndex(headers, ["flat", "flat code", "unit", "unit no"]);

  if (emailColumn < 0) {
    throw new Error("The workbook must contain an email, Email ID, or Resident Email column.");
  }

  const residents: ResidentCandidate[] = [];
  const flatMappings: ResidentCandidate[] = [];
  const errors: string[] = [];
  const seenEmails = new Set<string>();
  let invalid = 0;
  let duplicates = 0;
  let sourceRows = 0;

  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber++) {
    const row = worksheet.getRow(rowNumber);
    const rawEmail = cleanText(row.getCell(emailColumn + 1).value);
    const name = nameColumn >= 0 ? cleanText(row.getCell(nameColumn + 1).value) : "";
    const flatCode = flatColumn >= 0 ? cleanText(row.getCell(flatColumn + 1).value) : "";
    if (!rawEmail && !name && !flatCode) continue;
    sourceRows++;

    const parsedEmail = Email.safeParse(rawEmail.toLowerCase());
    if (!parsedEmail.success) {
      invalid++;
      errors.push(`Row ${rowNumber}: invalid email${rawEmail ? ` ${JSON.stringify(rawEmail)}` : " (blank)"}`);
      continue;
    }
    const email = parsedEmail.data;
    const candidate = { rowNumber, email, name: name || null, flatCode: flatCode.toUpperCase() || null };
    flatMappings.push(candidate);
    if (seenEmails.has(email)) {
      duplicates++;
      errors.push(`Row ${rowNumber}: duplicate email ${email}; first workbook occurrence retained for login, all flat mappings retained`);
      continue;
    }
    seenEmails.add(email);
    residents.push(candidate);
  }

  return {
    residents,
    flatMappings,
    summary: { sourceRows, accepted: residents.length, invalid, duplicates, errors },
  };
}

export async function parseResidentWorkbook(buffer: Buffer, sheetName?: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const worksheet = (sheetName ? workbook.getWorksheet(sheetName) : workbook.getWorksheet("Sheet1"))
    ?? workbook.worksheets[0];
  if (!worksheet) throw new Error("The workbook does not contain a readable worksheet.");
  return normalizeResidentRows(worksheet);
}

async function resolveCommunity(client: Client, requested: string | undefined): Promise<{ id: string; name: string }> {
  if (requested) {
    const byIdOrName = await client.query(
      `SELECT id, name FROM communities WHERE id::text=$1 OR lower(name)=lower($1) LIMIT 1`,
      [requested],
    );
    if (byIdOrName.rowCount !== 1) throw new Error(`Community not found: ${requested}`);
    return byIdOrName.rows[0];
  }

  const communities = await client.query(`SELECT id, name FROM communities ORDER BY created_at, name`);
  if (communities.rowCount === 0) throw new Error("No community exists in the target database.");
  if (communities.rowCount !== 1) {
    throw new Error("Multiple communities exist. Pass --community with the community UUID or name.");
  }
  return communities.rows[0];
}

type QueryClient = Pick<Client, "query">;

export async function importResidents(
  client: QueryClient,
  communityId: string,
  filename: string,
  residents: ResidentCandidate[],
  flatMappings: ResidentCandidate[],
  actor: string,
  actorUserId?: string,
) {
  await client.query("BEGIN");
  try {
    const batch = await client.query(
      `INSERT INTO import_batches (community_id, filename, kind, uploaded_by, row_count, status)
       VALUES ($1,$2,'residents',$3,$4,'staged') RETURNING id`,
      [communityId, filename, actorUserId ?? null, residents.length],
    );
    const batchId = batch.rows[0].id;
    let inserted = 0;
    let updated = 0;
    let flatsCreated = 0;
    const touchedExistingUsers = new Set<string>();

    for (const mapping of flatMappings) {
      if (!mapping.flatCode) continue;
      const flat = await client.query(
        `INSERT INTO flats (community_id, code, owner_email)
         VALUES ($1,$2,$3)
         ON CONFLICT (community_id, code) DO UPDATE SET owner_email=EXCLUDED.owner_email
         RETURNING (xmax = 0) AS inserted`,
        [communityId, mapping.flatCode, mapping.email],
      );
      if (flat.rows[0].inserted) flatsCreated++;
    }

    for (const resident of residents) {
      const existingAllowed = await client.query(`SELECT email FROM allowed_emails WHERE email=$1`, [resident.email]);
      let flatId: string | null = null;
      if (resident.flatCode) {
        const flat = await client.query(`SELECT id FROM flats WHERE community_id=$1 AND code=$2`, [communityId, resident.flatCode]);
        flatId = flat.rows[0]?.id ?? null;
      }

      await client.query(
        `INSERT INTO allowed_emails
           (email, community_id, role, flat_id, flat_code, name, invited_by, revoked_at)
         VALUES ($1,$2,'resident',$3,$4,$5,$6,NULL)
         ON CONFLICT (email) DO UPDATE SET
           community_id=EXCLUDED.community_id,
           role='resident',
           flat_id=EXCLUDED.flat_id,
           flat_code=EXCLUDED.flat_code,
           name=EXCLUDED.name,
           invited_by=EXCLUDED.invited_by,
           revoked_at=NULL`,
        [resident.email, communityId, flatId, resident.flatCode, resident.name, actor],
      );
      if (existingAllowed.rowCount) updated++;
      else inserted++;

      const user = await client.query(
        `UPDATE users SET community_id=$2, name=COALESCE($3,name) WHERE email=$1 RETURNING id`,
        [resident.email, communityId, resident.name],
      );
      if (user.rowCount) {
        const userId = user.rows[0].id;
        await client.query(`DELETE FROM user_roles WHERE user_id=$1`, [userId]);
        await client.query(`INSERT INTO user_roles (user_id, role) VALUES ($1,'resident')`, [userId]);
        touchedExistingUsers.add(userId);
      }

      await client.query(
        `INSERT INTO import_staging (batch_id, row_no, raw_json, mapped_json)
         VALUES ($1,$2,$3,$4)`,
        [
          batchId,
          resident.rowNumber,
          { source_row: resident.rowNumber },
          { email: resident.email, name: resident.name, flat_code: resident.flatCode, role: "resident" },
        ],
      );
    }

    await client.query(`UPDATE import_batches SET status='committed' WHERE id=$1`, [batchId]);
    await client.query(
      `INSERT INTO audit_log (community_id, actor_user_id, actor_email, entity, entity_id, action, after)
       VALUES ($1,$2,$3,'resident_import',$4,'import',$5)`,
      [
        communityId,
        actorUserId ?? null,
        actor,
        batchId,
        JSON.stringify({ filename, accepted: residents.length, inserted, updated, flatsCreated, existingUsersSynced: touchedExistingUsers.size }),
      ],
    );
    await client.query("COMMIT");
    return { batchId, inserted, updated, flatsCreated, existingUsersSynced: touchedExistingUsers.size };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function usage() {
  console.log(`Usage: npm run import:residents -- <workbook.xlsx> [options]\n\n` +
    `Options:\n` +
    `  --community <uuid-or-name>  Target community (required when the DB has multiple)\n` +
    `  --sheet <name>             Worksheet to import (default: Sheet1)\n` +
    `  --dry-run                  Validate and print results without changing the DB\n` +
    `  --actor <email>            Audit actor shown in invited_by/audit_log\n`);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes("--help") || args.includes("-h")) {
    usage();
    return;
  }

  const workbookPath = path.resolve(args[0]);
  const option = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const dryRun = args.includes("--dry-run");
  const sheetName = option("--sheet") ?? "Sheet1";
  const actor = option("--actor") ?? "resident-import";

  if (!fs.existsSync(workbookPath)) throw new Error(`Workbook not found: ${workbookPath}`);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(workbookPath);
  const worksheet = workbook.getWorksheet(sheetName);
  if (!worksheet) throw new Error(`Worksheet not found: ${sheetName}`);

  const { residents, flatMappings, summary } = normalizeResidentRows(worksheet);
  console.log(JSON.stringify({ ...summary, errors: undefined }, null, 2));
  if (summary.errors.length) {
    console.log("Validation issues:");
    for (const error of summary.errors) console.log(`- ${error}`);
  }
  if (!residents.length) throw new Error("No valid resident rows were found.");

  if (dryRun) {
    console.log("Dry run complete; database was not changed.");
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const community = await resolveCommunity(client, option("--community"));
    const result = await importResidents(client, community.id, path.basename(workbookPath), residents, flatMappings, actor);
    console.log(JSON.stringify({ community: community.name, ...result }, null, 2));
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
