import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "pg";

const KEEP_EMAIL = (process.env.KEEP_SUPERADMIN_EMAIL ?? "admin@cgboulevard.com")
  .trim()
  .toLowerCase();
const SOURCE_EMAIL = (process.env.SOURCE_SUPERADMIN_EMAIL ?? "admin@example.com")
  .trim()
  .toLowerCase();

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

export async function cleanupUsers(databaseUrl: string, keepEmail: string, sourceEmail = SOURCE_EMAIL) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");

    let kept = await client.query(`SELECT id, email, password_hash FROM users WHERE lower(email)=$1`, [keepEmail]);
    let whitelist = await client.query(`SELECT email, role FROM allowed_emails WHERE lower(email)=$1`, [keepEmail]);

    if (kept.rowCount !== 1 || whitelist.rowCount !== 1 || !kept.rows[0].password_hash) {
      if (!sourceEmail || sourceEmail === keepEmail) {
        throw new Error(
          `Refusing to delete: ${keepEmail} must exist as a complete superadmin account, or provide a different SOURCE_SUPERADMIN_EMAIL.`,
        );
      }

      const source = await client.query(
        `SELECT id, community_id, email, name, password_hash
           FROM users
          WHERE lower(email)=$1`,
        [sourceEmail],
      );
      if (source.rowCount !== 1 || !source.rows[0].password_hash) {
        throw new Error(
          `Refusing to delete: source superadmin ${sourceEmail} is missing or has no password, and ${keepEmail} is incomplete.`,
        );
      }

      const sourceWhitelist = await client.query(
        `SELECT community_id, role, flat_id, name, invited_by
           FROM allowed_emails
          WHERE lower(email)=$1`,
        [sourceEmail],
      );
      if (sourceWhitelist.rowCount !== 1 || sourceWhitelist.rows[0].role !== "superadmin") {
        throw new Error(`Refusing to delete: ${sourceEmail} is not a whitelisted superadmin.`);
      }

      await client.query(
        `INSERT INTO users (community_id, email, name, password_hash)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (email) DO UPDATE
           SET community_id=EXCLUDED.community_id,
               name=COALESCE(users.name, EXCLUDED.name),
               password_hash=COALESCE(users.password_hash, EXCLUDED.password_hash)`,
        [source.rows[0].community_id, keepEmail, source.rows[0].name ?? "Super Admin", source.rows[0].password_hash],
      );
      await client.query(
        `INSERT INTO allowed_emails (email, community_id, role, flat_id, name, invited_by)
         VALUES ($1,$2,'superadmin',NULL,$3,$4)
         ON CONFLICT (email) DO UPDATE
           SET community_id=EXCLUDED.community_id,
               role='superadmin',
               flat_id=NULL,
               name=COALESCE(allowed_emails.name, EXCLUDED.name),
               invited_by='system',
               revoked_at=NULL`,
        [keepEmail, sourceWhitelist.rows[0].community_id, sourceWhitelist.rows[0].name ?? "Super Admin", "system"],
      );

      kept = await client.query(`SELECT id, email, password_hash FROM users WHERE lower(email)=$1`, [keepEmail]);
      whitelist = await client.query(`SELECT email, role FROM allowed_emails WHERE lower(email)=$1`, [keepEmail]);
    }

    if (kept.rowCount !== 1 || whitelist.rowCount !== 1 || !kept.rows[0].password_hash) {
      throw new Error(`Refusing to delete: ${keepEmail} must exist as a complete login-enabled whitelist entry.`);
    }

    const keepUserId = kept.rows[0].id;
    await client.query(`DELETE FROM user_roles WHERE user_id=$1`, [keepUserId]);
    await client.query(
      `INSERT INTO user_roles (user_id, role) VALUES ($1,'superadmin'),($1,'admin') ON CONFLICT DO NOTHING`,
      [keepUserId],
    );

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
    await client.query(`UPDATE allowed_emails SET role='superadmin', revoked_at=NULL, invited_by='system' WHERE lower(email)=$1`, [keepEmail]);

    const finalCheck = await client.query(
      `SELECT
         (SELECT count(*)::int FROM users) AS users,
         (SELECT count(*)::int FROM allowed_emails) AS allowed,
         EXISTS (
           SELECT 1 FROM users u
           JOIN user_roles ur ON ur.user_id=u.id
           JOIN allowed_emails ae ON lower(ae.email)=lower(u.email)
           WHERE lower(u.email)=$1 AND u.password_hash IS NOT NULL
             AND ae.role='superadmin' AND ae.revoked_at IS NULL
             AND ur.role='superadmin'
         ) AS superadmin_ready`,
      [keepEmail],
    );
    if (finalCheck.rows[0].users !== 1 || finalCheck.rows[0].allowed !== 1 || !finalCheck.rows[0].superadmin_ready) {
      throw new Error("Refusing to commit: final superadmin safety check failed.");
    }

    await client.query("COMMIT");
    return { keepEmail, sourceEmail, keptUserId: keepUserId, allowedDeleted, usersDeleted };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  const databaseUrl = requireDatabaseUrl();
  console.log(`Preparing one-time cleanup; preserving ${KEEP_EMAIL}; source account: ${SOURCE_EMAIL}`);
  const backupPath = createBackup(databaseUrl);
  console.log(`Backup complete: ${backupPath}`);
  const result = await cleanupUsers(databaseUrl, KEEP_EMAIL, SOURCE_EMAIL);
  console.log(JSON.stringify({ backupPath, ...result }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Cleanup stopped: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}