/**
 * A start prints what its adapter reports about its transactions' level exactly once, whether the
 * adapter was passed in or built from the environment: the adapter logs none of it itself, so this
 * is the one print, and an adapter built from the environment, which has no logger, still has it
 * shown.
 *
 * What separates this from a plausible broken start: one that printed nothing for a provided
 * adapter (leaving it to the adapter's own logger, which may have none) answers no call, and one
 * that printed on both the provided and the built path for one adapter, or the adapter's own
 * warning beside the setting's, answers more than one.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCliAdapter } from "../../cli/utils/adapter";
import { createLogger } from "../../cli/utils/logger";
import { publishMysqlTransactionIsolation } from "../../database/mysql-transaction-isolation";
import { _resetEnvCache } from "../../shared/lib/env";
import { resolveAdapter } from "../boot/boot-schema";

/** A logger, a start's or a command's, recording each warning. */
function recordingLogger() {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      debug: () => undefined,
      info: () => undefined,
      error: () => undefined,
      warn: (message: string) => {
        warnings.push(message);
      },
    },
  };
}

describe("the warnings a start prints about its adapter's transaction level", () => {
  let dir: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    _resetEnvCache();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("prints a provided adapter's own warning once, as the adapter wrote it", async () => {
    const { warnings, logger } = recordingLogger();
    const provided = {
      getCapabilities: () => ({
        dialect: "sqlite",
        transactionIsolation: {
          level: "repeatable read",
          warning: "the adapter's own warning",
        },
      }),
    } as unknown as DrizzleAdapter;

    await resolveAdapter(provided, logger, undefined, { createsSchema: false });

    expect(warnings).toEqual(["the adapter's own warning"]);
  });

  it("prints the setting's warning once for an adapter built from the environment", async () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-resolve-adapter-isolation-"));
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", `file:${join(dir, "site.db")}`);
    _resetEnvCache();
    const { warnings, logger } = recordingLogger();

    const adapter = await resolveAdapter(undefined, logger, undefined, {
      createsSchema: true,
      mysqlTransactionIsolation: "repeatable read",
    });
    try {
      expect(warnings).toEqual([
        expect.stringContaining("applies to MySQL only"),
      ]);
    } finally {
      await adapter.disconnect();
    }
  });

  it("prints nothing again when a command starts the site on the adapter it opened", async () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-resolve-adapter-isolation-"));
    const { warnings, logger } = recordingLogger();
    const commandLogger = createLogger();
    vi.spyOn(commandLogger, "warn").mockImplementation(message => {
      warnings.push(message);
    });
    publishMysqlTransactionIsolation("repeatable read");

    const adapter = await createCliAdapter({
      dialect: "sqlite",
      databaseUrl: `file:${join(dir, "site.db")}`,
      logger: commandLogger,
    });
    try {
      await resolveAdapter(
        adapter as unknown as DrizzleAdapter,
        logger,
        undefined,
        { createsSchema: false, mysqlTransactionIsolation: "repeatable read" }
      );
      expect(warnings).toEqual([
        expect.stringContaining("applies to MySQL only"),
      ]);
    } finally {
      publishMysqlTransactionIsolation(undefined);
      await adapter.disconnect();
    }
  });
});
