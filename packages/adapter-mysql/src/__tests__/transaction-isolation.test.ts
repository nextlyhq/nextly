// The level the adapter opens its transactions at, decided from the configured
// level and the server's settings: its binary log and whether its sessions
// start with autocommit off.
//
// What separates a correct decision from a plausible broken one: READ
// COMMITTED is refused for writes only when the binary log is BOTH on and
// statement-based. A guard that looked at the format alone would drop to
// REPEATABLE READ on every server with logging off (where `binlog_format`
// still reads STATEMENT if so configured), and one that looked at `log_bin`
// alone would on every replicated server, ROW ones included. So each input is
// varied on its own. Where sessions start with autocommit off, the level is
// reported as REPEATABLE READ and NOTHING is sent: a decision that sent
// REPEATABLE READ there would be refused just as READ COMMITTED is (error
// 1568), so what is sent is checked apart from what is reported. That holds for
// a site's own "repeatable read" too: the refusal is of any level, not of READ
// COMMITTED. Elsewhere the site's own choice must never warn, and each warning
// must name the setting it is about.

import { describe, expect, it } from "vitest";

import {
  configuredIsolationFrom,
  decideTransactionIsolation,
  readSessionSettings,
  setTransactionIsolationStatement,
  type SessionSettings,
  type VariablesQueryClient,
} from "../transaction-isolation";

/** The settings of a server with the binary log as given and autocommit on. */
const withLog = (
  logBin: string | undefined,
  format: string | undefined
): SessionSettings => ({ logBin, format, autocommit: "ON" });

describe("the level the adapter's transactions open at", () => {
  it.each([
    ["the binary log off", withLog("OFF", "STATEMENT")],
    ["row-based logging", withLog("ON", "ROW")],
    ["mixed logging", withLog("ON", "MIXED")],
    [
      "a server reporting none of the settings",
      { logBin: undefined, format: undefined, autocommit: undefined },
    ],
    ["a server reporting no format", withLog("ON", undefined)],
    [
      "autocommit on, spelled 1",
      { logBin: "OFF", format: "ROW", autocommit: "1" },
    ],
  ])(
    "is READ COMMITTED with %s, sent, and warns of nothing",
    (_label, settings) => {
      for (const configured of [undefined, "read committed"] as const) {
        expect(decideTransactionIsolation(configured, settings)).toEqual({
          report: { level: "read committed" },
          send: "read committed",
        });
      }
    }
  );

  it("is READ COMMITTED when the settings could not be read", () => {
    expect(decideTransactionIsolation(undefined, undefined)).toEqual({
      report: { level: "read committed" },
      send: "read committed",
    });
  });

  it.each([
    ["ON", "STATEMENT"],
    ["1", "statement"],
    ["on", "Statement"],
  ])(
    "falls back to REPEATABLE READ, sent, warning and naming the fix, with log_bin %s and binlog_format %s",
    (logBin, format) => {
      for (const configured of [undefined, "read committed"] as const) {
        const decided = decideTransactionIsolation(
          configured,
          withLog(logBin, format)
        );
        expect(decided.report.level).toBe("repeatable read");
        expect(decided.send).toBe("repeatable read");
        expect(decided.report.warning).toContain("binlog_format=STATEMENT");
        expect(decided.report.warning).toContain(
          "binlog_format=MIXED, the smaller change, or ROW"
        );
        // Said of the server, before anyone changes it for one app.
        expect(decided.report.warning).toContain("every other app");
      }
    }
  );

  it.each(["OFF", "0", "off"])(
    "reports REPEATABLE READ and sends no level where sessions start with autocommit %s, warning and naming the fix",
    autocommit => {
      for (const configured of [
        undefined,
        "read committed",
        "repeatable read",
      ] as const) {
        const decided = decideTransactionIsolation(configured, {
          logBin: "OFF",
          format: "ROW",
          autocommit,
        });
        expect(decided.report.level).toBe("repeatable read");
        expect(decided.send).toBeUndefined();
        expect(decided.report.warning).toContain("autocommit off");
        expect(decided.report.warning).toContain("autocommit=1");
        expect(decided.report.warning).toContain("every other app");
      }
    }
  );

  it("names both fixes, and sends no level, where the binary log is statement-based and autocommit starts off", () => {
    const decided = decideTransactionIsolation(undefined, {
      logBin: "ON",
      format: "STATEMENT",
      autocommit: "OFF",
    });
    expect(decided.report.level).toBe("repeatable read");
    expect(decided.send).toBeUndefined();
    expect(decided.report.warning).toContain("binlog_format=MIXED");
    expect(decided.report.warning).toContain("autocommit=1");
  });

  it("warns of autocommit alone, and sends no level, where the site asks for REPEATABLE READ on a server with both", () => {
    const decided = decideTransactionIsolation("repeatable read", {
      logBin: "ON",
      format: "STATEMENT",
      autocommit: "OFF",
    });
    expect(decided.report.level).toBe("repeatable read");
    expect(decided.send).toBeUndefined();
    expect(decided.report.warning).toContain("autocommit=1");
    // The site asked for the level the binary log keeps.
    expect(decided.report.warning).not.toContain("binlog_format");
  });

  it("keeps REPEATABLE READ when the site asks for it, sent, with no warning, whatever the server logs", () => {
    for (const settings of [
      withLog("ON", "STATEMENT"),
      withLog("ON", "ROW"),
      undefined,
    ]) {
      expect(decideTransactionIsolation("repeatable read", settings)).toEqual({
        report: { level: "repeatable read" },
        send: "repeatable read",
      });
    }
  });

  it("answers a frozen decision and report, so no caller can change the level a pool runs at", () => {
    const decided = decideTransactionIsolation(undefined, undefined);
    expect(Object.isFrozen(decided)).toBe(true);
    expect(Object.isFrozen(decided.report)).toBe(true);
  });
});

describe("the adapter's own transactionIsolation option", () => {
  it("takes either level, and nothing when unset", () => {
    expect(configuredIsolationFrom(undefined)).toBeUndefined();
    expect(configuredIsolationFrom("read committed")).toBe("read committed");
    expect(configuredIsolationFrom("repeatable read")).toBe("repeatable read");
  });

  it.each(["REPEATABLE READ", "serializable", "", 1])(
    "refuses %j, naming the two levels, rather than reading it as READ COMMITTED",
    value => {
      expect(() => configuredIsolationFrom(value)).toThrow(
        /"read committed" or "repeatable read"/
      );
    }
  );
});

describe("reading the server's settings", () => {
  /** A server answering `SHOW VARIABLES` with `rows`, recording what it was asked. */
  function server(
    answer: () => Promise<unknown>
  ): VariablesQueryClient & { asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      query(sql: string) {
        asked.push(sql);
        return answer();
      },
    };
  }

  it("reads the three settings in one statement, by their names", async () => {
    const mysql = server(() =>
      Promise.resolve([
        [
          { Variable_name: "autocommit", Value: "OFF" },
          { Variable_name: "binlog_format", Value: "STATEMENT" },
          { Variable_name: "log_bin", Value: "ON" },
        ],
        [],
      ])
    );
    expect(await readSessionSettings(mysql)).toEqual({
      logBin: "ON",
      format: "STATEMENT",
      autocommit: "OFF",
    });
    expect(mysql.asked).toEqual([
      "SHOW SESSION VARIABLES WHERE Variable_name IN ('log_bin', 'binlog_format', 'autocommit')",
    ]);
  });

  it("leaves a setting the server does not report undefined", async () => {
    const tidbLike = server(() =>
      Promise.resolve([[{ Variable_name: "log_bin", Value: "OFF" }], []])
    );
    expect(await readSessionSettings(tidbLike)).toEqual({
      logBin: "OFF",
      format: undefined,
      autocommit: undefined,
    });
  });

  it("answers undefined when the read fails, rather than failing the connect", async () => {
    const refusing = server(() =>
      Promise.reject(Object.assign(new Error("denied"), { errno: 1227 }))
    );
    expect(await readSessionSettings(refusing)).toBeUndefined();
  });
});

describe("the statement that sets the next transaction's level", () => {
  it.each([
    ["read uncommitted", "SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED"],
    ["read committed", "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"],
    ["repeatable read", "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"],
    ["serializable", "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"],
  ])("spells %s as MySQL does", (level, statement) => {
    expect(setTransactionIsolationStatement(level)).toBe(statement);
  });

  it("has none for a level MySQL has no spelling for", () => {
    expect(setTransactionIsolationStatement("snapshot")).toBeUndefined();
  });
});
