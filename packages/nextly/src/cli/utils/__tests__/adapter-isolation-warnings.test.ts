/**
 * A CLI command prints what its adapter reports about its transactions' level, and where the
 * configured `db.mysql.transactionIsolation` could not apply, exactly once for the adapter it
 * opens, as a start prints them for its own: the adapter logs none of it itself.
 *
 * Read on a real SQLite adapter, whose dialect ignores the setting: the configured level, as the
 * config load published it, draws the one warning that says so. What separates this from a
 * plausible broken path: one that never prints for a CLI adapter answers no call, and one that
 * printed per connect step or per caller answers more than one.
 *
 * @module cli/utils/__tests__/adapter-isolation-warnings.test
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { publishMysqlTransactionIsolation } from "../../../database/mysql-transaction-isolation";
import {
  cameAfterConnecting,
  createCliAdapter,
  type CLIDatabaseAdapter,
} from "../adapter";
import { createLogger } from "../logger";

/** A command's logger, its warnings recorded rather than printed. */
function recordingLogger() {
  const logger = createLogger();
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  return { logger, warn };
}

describe("the warnings a CLI command prints about its adapter's transaction level", () => {
  let dir: string;
  let adapter: CLIDatabaseAdapter | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nextly-cli-adapter-isolation-"));
  });

  afterEach(async () => {
    await adapter?.disconnect();
    adapter = undefined;
    publishMysqlTransactionIsolation(undefined);
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("prints the configured level's warning once, through the command's logger", async () => {
    publishMysqlTransactionIsolation("repeatable read");
    const { logger, warn } = recordingLogger();

    adapter = await createCliAdapter({
      dialect: "sqlite",
      databaseUrl: `file:${join(dir, "site.db")}`,
      logger,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("applies to MySQL only")
    );
  });

  it("prints nothing where nothing is configured and the adapter reports no warning", async () => {
    const { logger, warn } = recordingLogger();

    adapter = await createCliAdapter({
      dialect: "sqlite",
      databaseUrl: `file:${join(dir, "site.db")}`,
      logger,
    });

    expect(warn).not.toHaveBeenCalled();
  });

  it("closes the connection where the warning cannot be printed, and ends on that error", async () => {
    publishMysqlTransactionIsolation("repeatable read");
    const { logger, warn } = recordingLogger();
    const failure = new Error("the output is closed");
    warn.mockImplementation(() => {
      throw failure;
    });
    const disconnect = vi.spyOn(SqliteAdapter.prototype, "disconnect");

    const error: unknown = await createCliAdapter({
      dialect: "sqlite",
      databaseUrl: `file:${join(dir, "site.db")}`,
      logger,
    }).catch((thrown: unknown) => thrown);

    expect(disconnect).toHaveBeenCalledOnce();
    expect(error).toBe(failure);
    // The database had answered, so no command reports this as a failed connection.
    expect(cameAfterConnecting(error)).toBe(true);
  });
});
