import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Super Admin email preservation", () => {
  it("uses the configured production identity as the default", () => {
    const files = [
      "../src/auth.ts",
      "../src/routes/auth.ts",
      "../scripts/seed.ts",
      "../scripts/cleanup-users.ts",
    ];
    files.forEach((file) => {
      const content = readFileSync(resolve(__dirname, file), "utf8");
      expect(content).toContain("admin@cgboulevard.com");
    });
  });

  it("renews the canonical superadmin and migrates the legacy email", () => {
    const seed = readFileSync(resolve(__dirname, "../scripts/seed.ts"), "utf8");
    const existingBranch = seed.slice(seed.indexOf("if (existing.rowCount)"));
    expect(existingBranch.slice(0, existingBranch.indexOf("const community"))).toContain(
      "ensureSuperadmin",
    );

    const migration = readFileSync(
      resolve(__dirname, "../db/migrations/0015_rename_superadmin_email.sql"),
      "utf8",
    );
    expect(migration).toContain("SET email = 'admin@cgboulevard.com'");
    expect(migration).toContain("WHERE lower(email) = 'admin@example.com'");
    expect(migration.match(/UPDATE /g)).toHaveLength(2);
    expect(migration).not.toContain("DELETE FROM users");

    const repair = readFileSync(
      resolve(__dirname, "../db/migrations/0016_ensure_canonical_superadmin_email.sql"),
      "utf8",
    );
    expect(repair).toContain("SET email = 'admin@cgboulevard.com'");
    expect(repair).toContain("WHERE lower(email) = 'admin@example.com'");
  });

  it("requires a verified target superadmin before one-time user deletion", () => {
    const cleanup = readFileSync(resolve(__dirname, "../scripts/cleanup-users.ts"), "utf8");
    expect(cleanup).toContain('SOURCE_SUPERADMIN_EMAIL ?? "admin@example.com"');
    expect(cleanup).toContain("final superadmin safety check failed");
    expect(cleanup).toContain("await client.query(\"ROLLBACK\")");
  });
});