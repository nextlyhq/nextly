/**
 * A plan's values in, the ones the target cannot store out, each naming its entry, field and
 * language. The case the check exists for is here at unit level: a SQLite site's 1965 date moved
 * into MySQL's `timestamp`, beside a millisecond that SQLite would have cut and MySQL rounds.
 */
import { describe, expect, it } from "vitest";

import type { TargetColumn } from "../column-limits";
import { findValueLimits, type PlannedValue } from "../find-value-limits";

const mysqlDate: TargetColumn = {
  dialect: "mysql",
  kind: "timestamp",
  dialectType: "timestamp",
  truncatesFractionalSeconds: false,
};
const mysqlTitle: TargetColumn = { dialect: "mysql", kind: "text" };

const post = { collection: "posts", id: "a1" };
const page = { collection: "pages", id: "b2" };

describe("findValueLimits", () => {
  it("lists each value the target cannot store, where it is, in the plan's order", () => {
    const values: PlannedValue[] = [
      {
        entry: post,
        field: "publishedAt",
        column: mysqlDate,
        value: "1965-03-01T00:00:00.000Z",
      },
      { entry: post, field: "title", column: mysqlTitle, value: "Hello" },
      {
        entry: page,
        field: "seo.title",
        language: "fr",
        column: mysqlTitle,
        value: "x".repeat(300),
      },
      {
        entry: page,
        field: "updatedAt",
        column: mysqlDate,
        value: "2024-05-01T10:00:00.700Z",
      },
    ];

    expect(findValueLimits(values)).toEqual([
      {
        entry: post,
        field: "publishedAt",
        severity: "error",
        rule: "date-out-of-range",
        given: "1965-03-01T00:00:00.000Z",
        message:
          "1965-03-01T00:00:00.000Z is before 1970-01-01T00:00:01.000Z, the earliest date a MySQL timestamp column holds.",
      },
      {
        entry: page,
        field: "seo.title",
        language: "fr",
        severity: "error",
        rule: "text-too-long",
        given: "text of 300 characters",
        message:
          "A MySQL varchar(255) column holds 255 characters, and this text has 300.",
      },
      {
        entry: page,
        field: "updatedAt",
        severity: "warning",
        rule: "date-precision",
        given: "2024-05-01T10:00:00.700Z",
        stored: "2024-05-01T10:00:01.000Z",
        message:
          "A MySQL timestamp column keeps whole seconds, rounded to the nearest: 2024-05-01T10:00:00.700Z is stored as 2024-05-01T10:00:01.000Z.",
      },
    ]);
  });

  it("finds nothing when every value fits", () => {
    expect(
      findValueLimits([
        {
          entry: post,
          field: "publishedAt",
          column: mysqlDate,
          value: "1999-12-31T23:59:59.000Z",
        },
        { entry: post, field: "title", column: mysqlTitle, value: null },
      ])
    ).toEqual([]);
  });

  it("finds the same 1965 date storable on PostgreSQL and SQLite", () => {
    const value = "1965-03-01T00:00:00.000Z";
    for (const dialect of ["postgresql", "sqlite"] as const) {
      expect(
        findValueLimits([
          {
            entry: post,
            field: "publishedAt",
            column: { dialect, kind: "timestamp" },
            value,
          },
        ])
      ).toEqual([]);
    }
  });
});
