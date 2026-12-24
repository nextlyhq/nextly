// The level the adapter opens its transactions at, decided from the configured
// level and the server's binary log.
//
// What separates a correct decision from a plausible broken one: READ
// COMMITTED is refused for writes only when the binary log is BOTH on and
// statement-based. A guard that looked at the format alone would drop to
// REPEATABLE READ on every server with logging off (where `binlog_format`
// still reads STATEMENT if so configured), and one that looked at `log_bin`
// alone would on every replicated server, ROW ones included. So each input is
// varied on its own. A site's own "repeatable read" must never warn, and the
// warning must name the setting that fixes it.

import { describe, expect, it } from "vitest";

import {
  decideTransactionIsolation,
  readBinaryLogSettings,
  setTransactionIsolationStatement,
  type VariablesQueryClient,
} from "../transaction-isolation";

describe("the level the adapter's transactions open at", () => {
  it.each([
    ["the binary log off", { logBin: "OFF", format: "STATEMENT" }],
    ["row-based logging", { logBin: "ON", format: "ROW" }],
    ["mixed logging", { logBin: "ON", format: "MIXED" }],
    [
      "a server reporting neither setting",
      { logBin: undefined, format: undefined },
    ],
    ["a server reporting no format", { logBin: "ON", format: undefined }],
  ])("is READ COMMITTED with %s, and warns of nothing", (_label, binaryLog) => {
    expect(decideTransactionIsolation(undefined, binaryLog)).toEqual({
      level: "read committed",
    });
    expect(decideTransactionIsolation("read committed", binaryLog)).toEqual({
      level: "read committed",
    });
  });

  it("is READ COMMITTED when the settings could not be read", () => {
    expect(decideTransactionIsolation(undefined, undefined)).toEqual({
      level: "read committed",
    });
  });

  it.each([
    ["ON", "STATEMENT"],
    ["1", "statement"],
    ["on", "Statement"],
  ])(
    "falls back to REPEATABLE READ, warning and naming the fix, with log_bin %s and binlog_format %s",
    (logBin, format) => {
      for (const configured of [undefined, "read committed"] as const) {
        const decided = decideTransactionIsolation(configured, {
          logBin,
          format,
        });
        expect(decided.level).toBe("repeatable read");
        expect(decided.warning).toContain("binlog_format=STATEMENT");
        expect(decided.warning).toContain("binlog_format=ROW (or MIXED)");
      }
    }
  );

  it("keeps REPEATABLE READ when the site asks for it, with no warning whatever the binary log", () => {
    for (const binaryLog of [
      { logBin: "ON", format: "STATEMENT" },
      { logBin: "ON", format: "ROW" },
      undefined,
    ]) {
      expect(decideTransactionIsolation("repeatable read", binaryLog)).toEqual({
        level: "repeatable read",
      });
    }
  });

  it("answers a frozen decision, so no caller can change the level a pool runs at", () => {
    expect(
      Object.isFrozen(decideTransactionIsolation(undefined, undefined))
    ).toBe(true);
  });
});

describe("reading the server's binary-log settings", () => {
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

  it("reads both settings in one statement, by their names", async () => {
    const mysql = server(() =>
      Promise.resolve([
        [
          { Variable_name: "binlog_format", Value: "STATEMENT" },
          { Variable_name: "log_bin", Value: "ON" },
        ],
        [],
      ])
    );
    expect(await readBinaryLogSettings(mysql)).toEqual({
      logBin: "ON",
      format: "STATEMENT",
    });
    expect(mysql.asked).toEqual([
      "SHOW SESSION VARIABLES WHERE Variable_name IN ('log_bin', 'binlog_format')",
    ]);
  });

  it("leaves a setting the server does not report undefined", async () => {
    const tidbLike = server(() =>
      Promise.resolve([[{ Variable_name: "log_bin", Value: "OFF" }], []])
    );
    expect(await readBinaryLogSettings(tidbLike)).toEqual({
      logBin: "OFF",
      format: undefined,
    });
  });

  it("answers undefined when the read fails, rather than failing the connect", async () => {
    const refusing = server(() =>
      Promise.reject(Object.assign(new Error("denied"), { errno: 1227 }))
    );
    expect(await readBinaryLogSettings(refusing)).toBeUndefined();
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
