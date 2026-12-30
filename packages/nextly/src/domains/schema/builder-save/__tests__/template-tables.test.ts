/**
 * The refusal of a Schema Builder change to a table a template made differently from how Nextly
 * declares it: refused where the database's table differs from the template's start, naming the
 * template and each difference, and left to the save where the two agree, where the template made
 * no such table, and where the database lacks it. No shipped template makes a table as Nextly
 * declares it today, so the agreeing case is seen only here.
 */
import { describe, expect, it } from "vitest";

import type { TableSpec } from "../../pipeline/diff/types";
import { refuseTemplateTableChange } from "../template-tables";

/** A table as the template's start reads it: what Nextly declares for the template's fields. */
const MADE: TableSpec = {
  name: "dc_things",
  columns: [
    { name: "id", type: "text", nullable: false, primaryKey: true },
    { name: "title", type: "text", nullable: true },
  ],
  indexes: [],
};

/** What the refusal throws for `made` and `live`, or undefined where it leaves the change. */
function refusalOf(made: TableSpec[], live: TableSpec[]): unknown {
  try {
    refuseTemplateTableChange({
      label: "Collection 'things'",
      table: "dc_things",
      made: { tables: made },
      live: { tables: live },
    });
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("refuseTemplateTableChange", () => {
  it("refuses a table the template made with more than Nextly declares, naming the template and the difference", () => {
    const live: TableSpec = {
      ...MADE,
      columns: [
        ...MADE.columns,
        { name: "status", type: "text", nullable: false },
      ],
    };

    expect(refusalOf([MADE], [live])).toMatchObject({
      code: "NEXTLY_MIGRATION_RESOLVE_PRECONDITION",
      message:
        "Collection 'things' came with the project's template, whose migration made its table dc_things differently from how Nextly declares it: dc_things.status present in DB. The Schema Builder cannot save a change to it yet, so nothing was changed.",
    });
  });

  it("leaves to the save a table the template made as Nextly declares it", () => {
    expect(refusalOf([MADE], [structuredClone(MADE)])).toBeUndefined();
  });

  it("leaves to the save a table the template did not make", () => {
    expect(refusalOf([], [MADE])).toBeUndefined();
  });

  it("leaves to the save a table the database lacks", () => {
    expect(refusalOf([MADE], [])).toBeUndefined();
  });
});
