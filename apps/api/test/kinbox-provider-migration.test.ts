import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(
    resolve(__dirname, "../prisma/migrations", name, "migration.sql"),
    "utf8",
  );

describe("Kinbox provider migrations (text only; applied to a disposable PostgreSQL 16 by hand)", () => {
  const providerMigration = read("20261210100000_kinbox_provider");
  const releaseMigration = read("20261210100100_kinbox_parser_release");

  it("adds the enum values without inserting kinbox rows in the same file", () => {
    expect(providerMigration).toContain(
      `ALTER TYPE "InboundWebhookProvider" ADD VALUE IF NOT EXISTS 'kinbox'`,
    );
    expect(providerMigration).toContain(
      `ALTER TYPE "DiagnosticSource" ADD VALUE IF NOT EXISTS 'kinbox'`,
    );
    expect(providerMigration).not.toMatch(/INSERT INTO/iu);
    // Automations add no WhatsApp number: no seat enum value.
    expect(providerMigration).not.toContain("WhatsappSeatProvider");
  });

  it("is additive only (no DROP/DELETE/UPDATE/ALTER COLUMN)", () => {
    for (const sql of [providerMigration, releaseMigration]) {
      expect(sql).not.toMatch(
        /\bDROP\b|\bDELETE\b|\bUPDATE\s+"|\bALTER\s+COLUMN\b|\bTRUNCATE\b/iu,
      );
    }
  });

  it("seeds the automation-v1 release certified (contract read from the real Kinbox calls)", () => {
    expect(releaseMigration).toContain("'inbound_parser_kinbox_automation_v1'");
    expect(releaseMigration).toContain("'automation-v1', 'certified'");
    expect(releaseMigration).toContain('"certifiedAt"');
    expect(releaseMigration).toContain(
      'ON CONFLICT ("provider", "version") DO NOTHING',
    );
  });
});
