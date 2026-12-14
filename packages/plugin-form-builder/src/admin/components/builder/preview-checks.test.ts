/**
 * The preview lays out a form's fields by the one width rule every surface
 * follows: run here against the shared table of cases, read by path so the
 * Forms plugin imports nothing of the admin's.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  rowColumns,
  rowsOf,
  shareOfRow,
  WHOLE_ROW_TYPES,
} from "./preview-checks";

interface WidthCases {
  wholeRowTypes: string[];
  stackBelowPx: number;
  cases: Array<{
    name: string;
    fields: Array<{ type: string; width?: string }>;
    rows: number[][];
  }>;
}

const table = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../admin/src/lib/forms/field-width-cases.json",
      import.meta.url
    ),
    "utf8"
  )
) as WidthCases;

describe("the shared table of width cases, in the preview", () => {
  it("has cases to run", () => {
    expect(table.cases.length).toBeGreaterThan(10);
  });

  it.each(table.cases.map(c => [c.name, c] as const))("%s", (_name, c) => {
    const fields = c.fields.map((f, i) => ({
      type: f.type,
      name: `f${i}`,
      ...(f.width === undefined ? {} : { admin: { width: f.width } }),
    }));
    const rows = rowsOf(fields, field => field).map(row =>
      row.map(field => fields.indexOf(field))
    );
    expect(rows).toEqual(c.rows);
  });

  it("names the same whole-row types the rule keeps", () => {
    expect([...WHOLE_ROW_TYPES].sort()).toEqual(
      [...table.wholeRowTypes].sort()
    );
  });
});

describe("a field's share of its row", () => {
  it("is its stored width, or the whole row where none can be read", () => {
    expect(shareOfRow({ type: "text", admin: { width: "50%" } })).toBe(50);
    expect(shareOfRow({ type: "text" })).toBe(100);
    for (const width of ["half", "0%", "120%", "", 50]) {
      expect(shareOfRow({ type: "text", admin: { width } })).toBe(100);
    }
  });

  it("draws a row's columns at their shares, the rest of a short row empty", () => {
    expect(rowColumns([50, 50])).toBe("50fr 50fr");
    expect(rowColumns([33, 33, 33])).toBe("33fr 33fr 33fr 1fr");
    expect(rowColumns([50])).toBe("50fr 50fr");
  });
});
