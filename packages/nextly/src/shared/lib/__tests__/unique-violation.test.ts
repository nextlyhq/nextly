/**
 * A duplicate is recognised by the code the database or core gives it, in
 * every shape it is thrown in, whatever language or version the server words
 * it in, and never by words alone.
 *
 * @module shared/lib/__tests__/unique-violation.test
 */
import { describe, expect, it } from "vitest";

import { toDbError } from "../../../database/errors";
import { NextlyError } from "../../../errors";
import { isDuplicate, isUniqueViolation } from "../unique-violation";

const thrown = (message: string, more: object, name = "Error") =>
  Object.assign(new Error(message), { name }, more);
const wrapped = (cause: Error) =>
  Object.assign(new Error("Failed query: insert"), {
    name: "DrizzleQueryError",
    cause,
  });

const DUPLICATES: [
  name: string,
  dialect: "postgresql" | "mysql" | "sqlite",
  error: Error,
][] = [
  [
    "PostgreSQL's, in German",
    "postgresql",
    thrown("doppelter Schlüsselwert verletzt Unique-Constraint", {
      code: "23505",
    }),
  ],
  [
    "MySQL's, in German",
    "mysql",
    thrown("Doppelter Eintrag für Schlüssel", {
      code: "ER_DUP_ENTRY",
      errno: 1062,
    }),
  ],
  [
    "MySQL's that names the key",
    "mysql",
    thrown("Can't write", { code: "ER_DUP_ENTRY_WITH_KEY_NAME", errno: 1586 }),
  ],
  [
    "SQLite's on a unique column",
    "sqlite",
    thrown("refused", { code: "SQLITE_CONSTRAINT_UNIQUE" }),
  ],
  [
    "SQLite's on a primary key",
    "sqlite",
    thrown("refused", { code: "SQLITE_CONSTRAINT_PRIMARYKEY" }),
  ],
  [
    "SQLite's on a numeric primary key",
    "sqlite",
    thrown("refused", { code: "SQLITE_CONSTRAINT_ROWID" }),
  ],
];

describe("a duplicate, by its code", () => {
  it.each(DUPLICATES)("%s", (_name, dialect, error) => {
    expect(isDuplicate(error)).toBe(true);
    expect(isDuplicate(wrapped(error))).toBe(true);
    expect(isUniqueViolation(error)).toBe(true);
    expect(toDbError(dialect, error).kind).toBe("unique-violation");
    expect(isDuplicate(toDbError(dialect, error))).toBe(true);
    expect(
      isDuplicate(NextlyError.fromDatabaseError(toDbError(dialect, error)))
    ).toBe(true);
  });

  it("core's own refusal, and an adapter's", () => {
    expect(isDuplicate(NextlyError.duplicate({ message: "Taken." }))).toBe(
      true
    );
    expect(isDuplicate(thrown("refused", { kind: "unique_violation" }))).toBe(
      true
    );
  });
});

describe("not a duplicate", () => {
  it.each([
    ["words alone", thrown("duplicate key value already exists", {})],
    [
      "another refusal that speaks of one",
      thrown("duplicate entry", { code: "ER_BAD_FIELD_ERROR", errno: 1054 }),
    ],
    [
      "a missing reference",
      thrown("unique constraint", { code: "SQLITE_CONSTRAINT_FOREIGNKEY" }),
    ],
    [
      "core's refusal of something else",
      NextlyError.validation({
        errors: [{ path: "a", code: "X", message: "It already exists." }],
      }),
    ],
    ["nothing", undefined],
    ["a string", "duplicate"],
  ])("%s", (_name, error) => {
    expect(isDuplicate(error)).toBe(false);
  });

  it("a failure of its own that wraps one, which is still found by the chain", () => {
    const failure = new Error("The seed failed", { cause: DUPLICATES[0][2] });
    expect(isDuplicate(failure)).toBe(false);
    expect(isUniqueViolation(failure)).toBe(true);
  });
});
