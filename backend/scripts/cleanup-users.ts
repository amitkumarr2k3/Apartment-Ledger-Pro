import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "pg";

const KEEP_EMAIL = (process.env.KEEP_SUPERADMIN_EMAIL ?? "admin@cgboulevard.com").trim().toLowerCase();

function requireDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
  return databaseUrl;
}

function createBackup(databaseUrl: string): string {
  const directory = path.resolve(process.env.BACKUP_DIR ?? "/tmp/resident-cleanup-backups");
  fs.mkdirSync(directory, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const backupPath = path.join(directory, `before-user-cleanup-${timestamp}.dump`);
  const result = spawnSync("pg_dump", ["--format=custom", "--file", backupPath, "--dbname", databaseUrl], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) throw new Error(`Could not run pg_dump: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Database backup failed (pg_dump exit ${result.status}). No users were deleted.`);
  if (!fs.existsSync(backupPath) || fs.statSync(backupPath).size === 0) {
    throw new Error("Database backup was not created. No users were deleted.");
  }
  return backupPath;
}

export async function cleanupUsers(databaseUrl: string, keepEmail: string) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const kept = await client.query(`SELECT id, email FROM users WHERE lower(email)=$1`, [keepEmail]);
    const whitelist = await client.query(`SELECT email, role FROM allowed_emails WHERE lower(email)=$1`, [keepEmail]);
    if (kept.rowCount !== 1 || whitelist.rowCount !== 1 || whitelist.rows[0].role !== "superadmin") {
      throw new Error(`Refusing to delete: ${keepEmail} must exist as both a user and superadmin whitelist entry.`);
    }

    const keepUserId = kept.rows[0].id;

    // Move non-user-facing historical ownership to the retained account so
    // restrictive foreign keys do not recreate the removed users or block
    // the one-time purge. Authentication and resident traces are removed.
    await client.query(`UPDATE transactions SET created_by=$1 WHERE created_by IS DISTINCT FROM $1 AND created_by IS NOT NULL`, [keepUserId]);
    await client.query(`UPDATE import_batches SET uploaded_by=$1 WHERE uploaded_by IS DISTINCT FROM $1 AND uploaded_by IS NOT NULL`, [keepUserId]);
    await client.query(`UPDATE audited_reports SET uploaded_by=$1 WHERE uploaded_by IS DISTINCT FROM $1 AND uploaded_by IS NOT NULL`, [keepUserId]);
    await client.query(`UPDATE chart_annotations SET created_by=$1 WHERE created_by IS DISTINCT FROM $1`, [keepUserId]);
    await client.query(`UPDATE chart_annotations SET updated_by=$1 WHERE updated_by IS DISTINCT FROM $1`, [keepUserId]);

    await client.query(`DELETE FROM otp_codes WHERE lower(email)<>$1`, [keepEmail]);
    await client.query(`DELETE FROM audit_log WHERE lower(COALESCE(actor_email,''))<>$1`, [keepEmail]);
    const allowedDeleted = (await client.query(`DELETE FROM allowed_emails WHERE lower(email)<>$1 RETURNING email`, [keepEmail])).rowCount ?? 0;
    await client.query(`UPDATE flats SET owner_email=NULL WHERE lower(COALESCE(owner_email,''))<>$1`, [keepEmail]);
    const usersDeleted = (await client.query(`DELETE FROM users WHERE lower(email)<>$1 RETURNING id`, [keepEmail])).rowCount ?? 0;
    await client.query(`DELETE FROM user_roles WHERE user_id=$1`, [keepUserId]);
    await client.query(`INSERT INTO user_roles (user_id, role) VALUES ($1,'superadmin'),($1,'admin') ON CONFLICT DO NOTHING`, [keepUserId]);
    await client.query(`UPDATE allowed_emails SET role='superadmin', revoked_at=NULL, invited_by='system' WHERE lower(email)=$1`, [keepEmail]);
    await client.query("COMMIT");
    return { keepEmail, keptUserId: keepUserId, allowedDeleted, usersDeleted };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  const databaseUrl = requireDatabaseUrl();
  console.log(`Preparing one-time cleanup; preserving only ${KEEP_EMAIL}`);
  const backupPath = createBackup(databaseUrl);
  console.log(`Backup complete: ${backupPath}`);
  const result = await cleanupUsers(databaseUrl, KEEP_EMAIL);
  console.log(JSON.stringify({ backupPath, ...result }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Cleanup stopped: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
