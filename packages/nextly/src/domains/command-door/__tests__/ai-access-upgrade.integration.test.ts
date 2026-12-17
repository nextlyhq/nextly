/**
 * A site upgraded to this release from the previous one reads AI access Off,
 * on every configured dialect.
 *
 * The database is the upgrade gate's baseline: the playground's database as
 * the previous published release left it (`apps/playground/upgrade-gate`),
 * restored into a database of the test's own. It is then brought up to this
 * release's core schema as `nextly migrate` brings it (the core reconcile),
 * and read as every reader of the setting reads it. The control is that the
 * database is that release's, holding the `nextly_meta` rows it wrote, and
 * none of the setting's.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { getDialectTables } from "../../../database/index";
import { createAdapter } from "../../../database/factory";
import { SchemaRegistry } from "../../../database/schema-registry";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import { forgetAILock, recordAILock } from "../../ai/ai-switch";
import { MetaService } from "../../meta/services/meta-service";
import { getSchemaEventsDdl } from "../../schema/events/schema-events-ddl";
import { reconcileCore } from "../../schema/migrate/core-reconcile";
import { AI_ACCESS_META_PREFIX } from "../ai-access-level";
import { effectiveAIAccessLevel, readAIAccess } from "../ai-access-setting";

/** The upgrade gate's baseline: the previous release's database, per dialect. */
const BASELINE = join(
  fileURLToPath(import.meta.url),
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "apps",
  "playground",
  "upgrade-gate",
  "baseline"
);

/**
 * The Public role the baseline's release made on each dialect, by the id its
 * `nextly_meta` row names: a fresh database could not hold it.
 */
const BASELINE_PUBLIC_ROLE: Readonly<Record<TestDialect, string>> = {
  sqlite: "e5ed396a-58e3-4750-9fef-4f5da3f5a936",
  postgresql: "9a3e3693-2279-4c89-88b9-e116a99bf813",
  mysql: "d50b40dd-430f-4f35-8c3a-c2a51a838bd8",
};

/** Replay the baseline's dump into the empty database at `url`. */
async function restoreBaseline(
  dialect: TestDialect,
  url: string
): Promise<void> {
  const sql = readFileSync(join(BASELINE, dialect, "database.sql"), "utf8");
  if (dialect === "sqlite") {
    const { default: Sqlite } = await import("better-sqlite3");
    const db = new Sqlite(url.replace(/^file:/, ""));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
    return;
  }
  if (dialect === "mysql") {
    const { createConnection } = await import("mysql2/promise");
    const conn = await createConnection({ uri: url, multipleStatements: true });
    try {
      await conn.query(sql);
    } finally {
      await conn.end();
    }
    return;
  }
  const { Client } = await import("pg");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Every `nextly_meta` key the database holds. */
async function metaKeys(adapter: DrizzleAdapter): Promise<string[]> {
  const rows = await adapter.select<{ key: unknown }>("nextly_meta", {
    columns: ["key"],
  });
  return rows.map(row => String(row.key));
}

describe.each(getConfiguredTestDialects())(
  "AI access on a site upgraded from the previous release (%s)",
  (dialect: TestDialect) => {
    let drop: (() => Promise<void>) | undefined;
    let adapter: DrizzleAdapter | undefined;

    afterEach(async () => {
      await adapter?.disconnect().catch(() => undefined);
      adapter = undefined;
      await drop?.();
      drop = undefined;
      forgetAILock();
      vi.unstubAllEnvs();
      _resetEnvCache();
    }, 60_000);

    async function baselineDatabase(): Promise<string> {
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-ai-access-upgrade-"));
        drop = async () => rmSync(dir, { recursive: true, force: true });
        const url = `file:${join(dir, "site.db")}`;
        await restoreBaseline(dialect, url);
        return url;
      }
      const db = await createScratchDatabase(dialect, "nextly_aa_upgrade");
      drop = db.drop;
      await restoreBaseline(dialect, db.url);
      return db.url;
    }

    it("reads Off once migrated, with nothing of the setting stored", async () => {
      vi.stubEnv("NEXTLY_AI", undefined);
      _resetEnvCache();
      const url = await baselineDatabase();
      const connected = (await createAdapter({
        type: dialect,
        url,
      } as Parameters<typeof createAdapter>[0])) as DrizzleAdapter;
      adapter = connected;
      // The core tables registered, as a command installs them.
      const registry = new SchemaRegistry(dialect);
      registry.registerStaticSchemas(getDialectTables(dialect));
      connected.setTableResolver(registry);

      // Its core tables brought up to this release's, as `nextly migrate`
      // brings them on a deployment.
      await reconcileCore({
        db: connected.getDrizzle(),
        dialect,
        logger: { info: () => {}, warn: () => {} },
        allowDestructive: true,
        ensureLedger: async () => {
          if (await connected.tableExists("nextly_schema_events")) return;
          for (const stmt of getSchemaEventsDdl(dialect)) {
            await connected.executeQuery(stmt);
          }
        },
      });
      recordAILock({ environment: process.env });

      // The control: the database is the previous release's, a used site
      // whose own meta rows that release wrote are still there.
      const meta = new MetaService(connected, consoleLogger);
      expect(await meta.get("public-role-granted")).toMatchObject({
        role: BASELINE_PUBLIC_ROLE[dialect],
      });
      const keys = await metaKeys(connected);
      expect(keys.filter(key => key.startsWith(AI_ACCESS_META_PREFIX))).toEqual(
        []
      );
      expect(await readAIAccess(meta)).toEqual({
        level: "off",
        storedLevel: "off",
        lockedBy: null,
        changedAt: null,
      });
      expect(await effectiveAIAccessLevel(meta)).toEqual({
        level: "off",
        lockedBy: null,
      });
    }, 240_000);
  }
);
