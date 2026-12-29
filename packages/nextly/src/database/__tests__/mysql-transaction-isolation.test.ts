/**
 * `db.mysql.transactionIsolation`: checked, carried through the sanitized
 * config, and warned of where it cannot apply; and the adapter's own warning
 * shown as the adapter wrote it.
 *
 * What separates the right warnings from plausible wrong ones: the adapter's
 * warning is passed on whatever the setting says (it is the only voice an
 * adapter built from the environment has), the setting's own warnings fire
 * only where it was given and could not apply, and an adapter passed in that
 * already runs at the configured level draws none.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import { sanitizeConfig } from "../../shared/types/config";
import {
  mysqlTransactionIsolationFrom,
  publishMysqlTransactionIsolation,
  publishedMysqlTransactionIsolation,
  transactionIsolationWarnings,
} from "../mysql-transaction-isolation";

/** An adapter reporting `dialect` and, optionally, a transaction isolation. */
function reporting(
  dialect: string,
  transactionIsolation?: { level: string; warning?: string }
) {
  return {
    getCapabilities: () => ({
      dialect,
      ...(transactionIsolation === undefined ? {} : { transactionIsolation }),
    }),
  };
}

describe("db.mysql.transactionIsolation", () => {
  it("takes either level, and nothing when unset", () => {
    expect(mysqlTransactionIsolationFrom(undefined)).toBeUndefined();
    expect(mysqlTransactionIsolationFrom("read committed")).toBe(
      "read committed"
    );
    expect(mysqlTransactionIsolationFrom("repeatable read")).toBe(
      "repeatable read"
    );
  });

  it.each([["serializable"], ["READ COMMITTED"], [true], [{}]])(
    "refuses %j as a configuration error naming the setting",
    value => {
      let thrown: unknown;
      try {
        mysqlTransactionIsolationFrom(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(NextlyError);
      expect((thrown as NextlyError).code).toBe("CONFIGURATION_ERROR");
      expect((thrown as NextlyError).logMessage).toContain(
        "db.mysql.transactionIsolation"
      );
    }
  );

  it("is carried through the sanitized config, and left out when unset", () => {
    expect(
      sanitizeConfig({
        db: { mysql: { transactionIsolation: "repeatable read" } },
      }).db.mysql
    ).toEqual({ transactionIsolation: "repeatable read" });
    expect(sanitizeConfig({}).db.mysql).toEqual({});
  });

  it("is published for the CLI's adapter, an unset load replacing an earlier value", () => {
    publishMysqlTransactionIsolation("repeatable read");
    expect(publishedMysqlTransactionIsolation()).toBe("repeatable read");
    publishMysqlTransactionIsolation(undefined);
    expect(publishedMysqlTransactionIsolation()).toBeUndefined();
  });
});

describe("the warnings a start prints about its transactions' level", () => {
  const STATEMENT_LOG =
    "MySQL's binary log is statement-based ... Set binlog_format=ROW (or MIXED) on the server.";

  it("passes on the adapter's own warning, as written, whatever the setting", () => {
    const adapter = reporting("mysql", {
      level: "repeatable read",
      warning: STATEMENT_LOG,
    });
    for (const configured of [
      undefined,
      "read committed",
      "repeatable read",
    ] as const) {
      expect(transactionIsolationWarnings(adapter, configured, false)).toEqual([
        STATEMENT_LOG,
      ]);
      expect(transactionIsolationWarnings(adapter, configured, true)).toEqual([
        STATEMENT_LOG,
      ]);
    }
  });

  it("says nothing when the setting is unset and the adapter reports no warning", () => {
    expect(
      transactionIsolationWarnings(
        reporting("mysql", { level: "read committed" }),
        undefined,
        true
      )
    ).toEqual([]);
    expect(
      transactionIsolationWarnings(reporting("postgresql"), undefined, false)
    ).toEqual([]);
  });

  it.each([["postgresql"], ["sqlite"]])(
    "says the setting is ignored on %s",
    dialect => {
      const [warning, ...rest] = transactionIsolationWarnings(
        reporting(dialect),
        "repeatable read",
        false
      );
      expect(rest).toEqual([]);
      expect(warning).toContain("db.mysql.transactionIsolation");
      expect(warning).toContain(dialect);
      expect(warning).toContain("ignored");
    }
  );

  it("says the setting did not reach an adapter passed in that runs at another level", () => {
    const [warning, ...rest] = transactionIsolationWarnings(
      reporting("mysql", { level: "read committed" }),
      "repeatable read",
      true
    );
    expect(rest).toEqual([]);
    expect(warning).toContain("read committed");
    expect(warning).toContain("createMySqlAdapter");
  });

  it("says nothing of an adapter passed in that already runs at the configured level, or one Nextly built", () => {
    const keptRepeatableRead = reporting("mysql", { level: "repeatable read" });
    expect(
      transactionIsolationWarnings(keptRepeatableRead, "repeatable read", true)
    ).toEqual([]);
    expect(
      transactionIsolationWarnings(keptRepeatableRead, "repeatable read", false)
    ).toEqual([]);
  });
});
