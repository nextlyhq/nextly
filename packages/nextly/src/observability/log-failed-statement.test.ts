/**
 * A log line of a failed statement names the statement and the database's reason, without the
 * values the statement was sent with, wherever in what is logged they stand.
 */
import { inspect } from "node:util";

import { DrizzleQueryError } from "drizzle-orm/errors";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeError } from "../errors/describe-error";
import { failureText } from "../errors/failure-text";
import { NextlyError } from "../errors/nextly-error";
import { consoleLogger } from "../shared/types";

import { getNextlyLogger } from "./logger";
import { safeToLog } from "./mask-emails";

const SQL = "insert into `pages` (`title`, `door`) values (?, ?)";
const VALUE = "a value of the page";
/** The driver's error as mysql2 gives it: the statement with its values written into it. */
const driver = () =>
  Object.assign(new Error("Column 'title' cannot be null"), {
    code: "ER_BAD_NULL_ERROR",
    errno: 1048,
    sqlState: "23000",
    sqlMessage: "Column 'title' cannot be null",
    sql: `insert into pages (title, door) values ('${VALUE}', '{}')`,
  });
const statement = () =>
  new DrizzleQueryError(SQL, [VALUE, { deep: VALUE }], driver());
/** As an adapter hands it on: the driver's words, its statement as the detail, Drizzle's error as the cause. */
const databaseError = () => {
  const cause = statement();
  return Object.assign(new Error("Column 'title' cannot be null", { cause }), {
    kind: "not_null_violation",
    detail: driver().sql,
  });
};

const show = (value: unknown) =>
  inspect(value, { depth: Infinity, showHidden: true });

afterEach(() => vi.restoreAllMocks());

describe("a failed statement in a log line", () => {
  it.each<[string, () => unknown]>([
    ["the error itself", statement],
    ["an adapter's error around it", databaseError],
    [
      "a cause at any depth",
      () =>
        NextlyError.internal({
          cause: new Error("a", {
            cause: new Error("b", { cause: databaseError() }),
          }),
        }),
    ],
    [
      "an error that copied its message",
      () => new Error(`Not stored: ${statement().message}`),
    ],
    [
      "a list of errors",
      () =>
        new AggregateError([new Error("one"), databaseError()], "two failed"),
    ],
    [
      "the fields of the error as a plain object",
      () => ({ ...statement(), message: statement().message }),
    ],
    ["its message as text", () => ({ error: statement().message })],
    ["its stack as text", () => ({ err: statement().stack })],
  ])("has no value in %s", (_where, make) => {
    const line = show(safeToLog({ slug: "home", failure: make() }));
    expect(line).not.toContain(VALUE);
    expect(line).toContain(
      "insert into `pages` (`title`, `door`) values (?, ?)"
    );
  });

  it("keeps the driver's code and reason, and the frames of the stack", () => {
    const line = show(safeToLog({ error: databaseError() }));
    expect(line).toContain("ER_BAD_NULL_ERROR");
    expect(line).toContain("1048");
    expect(line).toContain("Column 'title' cannot be null");
    expect(line).toContain("log-failed-statement.test");
  });

  it("has none in development either, by both loggers", () => {
    vi.stubEnv("NODE_ENV", "development");
    const written: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...line: unknown[]) => {
      written.push(line);
    });
    consoleLogger.error("Failed", { error: databaseError() });
    getNextlyLogger().error({ message: "Failed", error: databaseError() });
    vi.unstubAllEnvs();
    expect(written).toHaveLength(2);
    expect(show(written)).not.toContain(VALUE);
  });

  describe("whose database answers in words that are not known", () => {
    const said = `Verdichteter Eintrag „${VALUE}“ gibt es schon`;
    /** The driver's error in those words, and an adapter's around it. */
    const foreign = (code: string, errno: number | undefined) => {
      const own = Object.assign(new Error(said), {
        code,
        errno,
        ...(errno === undefined ? { severity: "FEHLER" } : {}),
        sqlMessage: said,
        sql: `insert into pages (title) values ('${VALUE}')`,
      });
      const cause = new DrizzleQueryError(SQL, [VALUE], own);
      return Object.assign(new Error(`Query failed: ${said}`, { cause }), {
        code,
        kind: "unique_violation",
        detail: own.sql,
      });
    };

    it.each([
      ["ER_DUP_ENTRY", 1062, "ER_DUP_ENTRY (1062)"],
      ["22P02", undefined, "invalid_text_representation (22P02)"],
    ])(
      "gives the code and its name in their place, for %s",
      (code, errno, named) => {
        const error = foreign(code, errno);
        const around = new Error(`Not stored: ${error.message}`, {
          cause: error,
        });
        const line = show(safeToLog({ error: around }));
        expect(line).not.toContain(VALUE);
        expect(line).not.toContain("Eintrag");
        expect(line).toContain("Not stored: ");
        expect(line).toContain(named);
        expect(line).toContain("log-failed-statement.test");
        for (const text of [failureText(around), describeError(error)]) {
          expect(text).not.toContain(VALUE);
          expect(text).toContain(named);
        }
        // A line walked again says the same.
        expect(show(safeToLog(safeToLog({ error: around })))).toBe(line);
      }
    );

    it("keeps them where the code is not one that holds a value", () => {
      const plain = "Verbindung getrennt";
      const error = Object.assign(new Error(plain), {
        code: "ER_SOMETHING_ELSE",
        errno: 9999,
        sqlMessage: plain,
      });
      expect(show(safeToLog({ error }))).toContain(plain);
      expect(failureText(error)).toBe(plain);
    });
  });

  it("leaves the error it was given as it was", () => {
    const error = databaseError();
    const before = show(error);
    safeToLog({ error });
    expect(show(error)).toBe(before);
  });

  it("keeps the rest of what is logged where reading a field throws", () => {
    const thrown = {
      slug: "home",
      get message(): string {
        throw new Error("not to be read");
      },
      get cause(): unknown {
        throw new Error("not to be read");
      },
    };
    expect(safeToLog({ thrown })).toMatchObject({ thrown: { slug: "home" } });
  });

  it.each([
    [
      'Expected "," or "}", but found "words of the page".',
      /but found "words of the page"/,
    ],
    ["Etwas anderes: words of the page", /values left out/],
  ])(
    "keeps a known detail of a value of the wrong type: %s",
    (detail, kept) => {
      const own = Object.assign(
        new Error("invalid input syntax for type json"),
        {
          code: "22P02",
          severity: "ERROR",
          detail,
        }
      );
      const line = show(safeToLog({ error: own }));
      expect(line).toMatch(kept);
      expect(line).toContain("invalid input syntax for type json");
    }
  );

  it("leaves out the detail of a broken constraint where the driver's error is gone", () => {
    const error = Object.assign(new Error("not stored"), {
      code: "23505",
      detail: `La clé (a)=(${VALUE}) existe`,
    });
    const line = show(safeToLog({ error }));
    expect(line).not.toContain(VALUE);
    expect(line).toContain("23505");
  });

  it("keeps a field named params of anything else", () => {
    const plain = { query: "size=2", params: ["size", 2] };
    expect(safeToLog(plain)).toEqual(plain);
  });
});
