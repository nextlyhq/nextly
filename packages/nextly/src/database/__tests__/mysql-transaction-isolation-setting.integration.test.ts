/**
 * `db.mysql.transactionIsolation` reaches the MySQL adapter Nextly builds
 * from the environment, and its transactions then open at the level it names:
 * the one a start builds (`resolveAdapter`, handed the config's value) and the
 * one a CLI command opens (`createCliAdapter`, reading the value the config
 * load published).
 *
 * The separating property is the level a transaction of that adapter actually
 * runs at, read from performance_schema for the transaction's own connection
 * (`@@transaction_isolation` is the session's level, which a per-transaction
 * `SET TRANSACTION` never shows). Each path is run with the setting and
 * without it, so a level that came from somewhere else (the server's default,
 * or an adapter that ignored the option) fails one of the two.
 *
 * MySQL only: the setting means nothing on the other dialects, which ignore
 * it (`mysql-transaction-isolation.test.ts`). Self-skips without
 * TEST_MYSQL_URL.
 */

// Set before anything reads the environment (its validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCliAdapter } from "../../cli/utils/adapter";
import { resolveAdapter } from "../../di/boot/boot-schema";
import { _resetEnvCache } from "../../shared/lib/env";
import type { Logger } from "../../shared/types";
import { publishMysqlTransactionIsolation } from "../mysql-transaction-isolation";

import { readDialectUrl } from "./integration/helpers/test-db";

const url = readDialectUrl("mysql");

/** The level the transaction `adapter` opens with no options runs at. */
async function levelOfATransaction(adapter: DrizzleAdapter): Promise<unknown> {
  return adapter.transaction(async tx => {
    // A read first, so the server has started the transaction.
    await tx.execute("SELECT 1");
    const [row] = await tx.execute<{ level: unknown }>(
      "SELECT ISOLATION_LEVEL AS level FROM performance_schema.events_transactions_current WHERE THREAD_ID = PS_CURRENT_THREAD_ID()"
    );
    return row?.level;
  });
}

/** A logger that prints nothing, and records what it was asked to warn of. */
function quietLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    debug: () => undefined,
    info: () => undefined,
    warn: message => {
      warnings.push(message);
    },
    error: () => undefined,
  };
}

const opened: DrizzleAdapter[] = [];

afterEach(async () => {
  for (const adapter of opened.splice(0)) await adapter.disconnect();
  publishMysqlTransactionIsolation(undefined);
  vi.unstubAllEnvs();
  _resetEnvCache();
});

describe.skipIf(url === null)(
  "db.mysql.transactionIsolation on the adapter Nextly builds",
  () => {
    async function startAdapter(setting: unknown): Promise<{
      adapter: DrizzleAdapter;
      logger: ReturnType<typeof quietLogger>;
    }> {
      vi.stubEnv("DB_DIALECT", "mysql");
      vi.stubEnv("DATABASE_URL", url ?? "");
      _resetEnvCache();
      const logger = quietLogger();
      const adapter = await resolveAdapter(undefined, logger, undefined, {
        createsSchema: false,
        mysqlTransactionIsolation: setting,
      });
      opened.push(adapter);
      return { adapter, logger };
    }

    it("opens a start's transactions at REPEATABLE READ when the config keeps it", async () => {
      const { adapter, logger } = await startAdapter("repeatable read");

      expect(await levelOfATransaction(adapter)).toBe("REPEATABLE READ");
      expect(adapter.getCapabilities().transactionIsolation).toEqual({
        level: "repeatable read",
      });
      expect(logger.warnings).toEqual([]);
    });

    it("opens a start's transactions at READ COMMITTED when the config says nothing", async () => {
      const { adapter, logger } = await startAdapter(undefined);

      expect(await levelOfATransaction(adapter)).toBe("READ COMMITTED");
      expect(logger.warnings).toEqual([]);
    });

    it("refuses a value that is neither level before connecting", async () => {
      await expect(startAdapter("serializable")).rejects.toMatchObject({
        code: "CONFIGURATION_ERROR",
      });
    });

    it("opens a CLI command's transactions at the level the config load published", async () => {
      publishMysqlTransactionIsolation("repeatable read");
      const kept = await createCliAdapter({
        dialect: "mysql",
        databaseUrl: url ?? "",
      });
      opened.push(kept as unknown as DrizzleAdapter);
      expect(await levelOfATransaction(kept as unknown as DrizzleAdapter)).toBe(
        "REPEATABLE READ"
      );

      publishMysqlTransactionIsolation(undefined);
      const plain = await createCliAdapter({
        dialect: "mysql",
        databaseUrl: url ?? "",
      });
      opened.push(plain as unknown as DrizzleAdapter);
      expect(
        await levelOfATransaction(plain as unknown as DrizzleAdapter)
      ).toBe("READ COMMITTED");
    });
  }
);
