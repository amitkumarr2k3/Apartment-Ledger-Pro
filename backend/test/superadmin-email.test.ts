import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Super Admin professional email", () => {
  it("uses cgboulevard.com defaults in runtime and seed configuration", () => {
    const files = [
      "../src/auth.ts",
      "../src/routes/auth.ts",
      "../scripts/seed.ts",
    ];
    files.forEach((file) => {
      const content = readFileSync(resolve(__dirname, file), "utf8");
      expect(content).toContain("admin@cgboulevard.com");
      expect(content).not.toContain('|| "admin@example.com"');
    });
  });

  it("migrates the legacy database identity without replacing its password or roles", () => {
    const sql = readFileSync(resolve(__dirname, "../db/migrations/0015_rename_superadmin_email.sql"), "utf8");
    expect(sql).toContain("UPDATE users");
    expect(sql).toContain("SET email = 'admin@cgboulevard.com'");
    expect(sql).toContain("WHERE lower(email) = 'admin@example.com'");
    expect(sql).toContain("UPDATE allowed_emails");
    expect(sql).not.toContain("updated_at = now()");
    expect(sql).not.toContain("DELETE FROM users");
  });
});
