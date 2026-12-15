/**
 * The Drizzle table the schema push hands drizzle-kit declares a MySQL slug's exact collation, as
 * the desired table the diff compares does. drizzle-kit builds each column it touches from this
 * table: a slug declared without its collation was restated under the table's default
 * (`utf8mb4_0900_ai_ci`) on every apply drizzle-kit made, undoing the exact comparison.
 *
 * What separates a correct table from a plausible broken one: the system slug and an author's own
 * slug both carry the collation the desired table states, read from that same rule; no other
 * column carries one; and neither PostgreSQL's nor SQLite's table does.
 */
import { getColumns } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";

import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import { FieldGroupSchemaService } from "../../../field-groups/services/field-group-schema-service";
import {
  buildDesiredTableFromComponentFields,
  buildDesiredTableFromFields,
} from "../../pipeline/diff/build-from-fields";
import { generateRuntimeSchema } from "../runtime-schema-generator";

/** Each column of the runtime table that declares a collation, with it. */
function collations(
  fields: FieldDefinition[],
  dialect: "mysql" | "postgresql" | "sqlite"
): Record<string, string> {
  const { table } = generateRuntimeSchema("dc_rsc_items", fields, dialect, {
    builtBy: "codeFirst",
  });
  const out: Record<string, string> = {};
  for (const [name, column] of Object.entries(
    getColumns(table as Parameters<typeof getColumns>[0])
  )) {
    const collation = (column as { collation?: unknown }).collation;
    if (typeof collation === "string") out[name] = collation;
  }
  return out;
}

/** The collations the desired table the diff compares states, by column. */
function desiredCollations(
  fields: FieldDefinition[],
  dialect: "mysql" | "postgresql" | "sqlite"
): Record<string, string> {
  const table = buildDesiredTableFromFields(
    "dc_rsc_items",
    fields as Parameters<typeof buildDesiredTableFromFields>[1],
    dialect,
    { builtBy: "codeFirst" }
  );
  return Object.fromEntries(
    table.columns.flatMap(column =>
      column.collation === undefined ? [] : [[column.name, column.collation]]
    )
  );
}

const systemSlug: FieldDefinition[] = [
  { name: "title", type: "text" } as FieldDefinition,
];
const authorSlug: FieldDefinition[] = [
  { name: "title", type: "text" } as FieldDefinition,
  {
    name: "slug",
    type: "text",
    required: true,
    unique: true,
  } as FieldDefinition,
  { name: "summary", type: "text" } as FieldDefinition,
];

describe("the runtime table's slug collation", () => {
  beforeAll(async () => {
    await Promise.all(
      ["mysql", "postgresql", "sqlite"].map(d => loadDialectTables(d))
    );
  });

  it("declares the system slug's exact collation on MySQL, as the desired table states it", () => {
    expect(collations(systemSlug, "mysql")).toEqual({
      slug: "utf8mb4_0900_bin",
    });
    expect(collations(systemSlug, "mysql")).toEqual(
      desiredCollations(systemSlug, "mysql")
    );
  });

  it("declares an author's own slug's exact collation on MySQL, and no other column's", () => {
    expect(collations(authorSlug, "mysql")).toEqual({
      slug: "utf8mb4_0900_bin",
    });
    expect(collations(authorSlug, "mysql")).toEqual(
      desiredCollations(authorSlug, "mysql")
    );
  });

  it("declares none for a field group's own slug field, whose desired table states none either", () => {
    const table = new FieldGroupSchemaService("mysql").generateRuntimeSchema(
      "comp_rsc_cards",
      authorSlug as never,
      { typeColumn: "_block_type" }
    );
    const declared = Object.entries(
      getColumns(table as Parameters<typeof getColumns>[0])
    ).flatMap(([name, column]) => {
      const collation = (column as { collation?: unknown }).collation;
      return typeof collation === "string" ? [[name, collation]] : [];
    });
    const desired = buildDesiredTableFromComponentFields(
      "comp_rsc_cards",
      authorSlug as never,
      "mysql",
      { builtBy: "fieldGroup", typeColumn: "_block_type" }
    ).columns.flatMap(column =>
      column.collation === undefined ? [] : [[column.name, column.collation]]
    );
    expect(declared).toEqual(desired);
  });

  it("declares none on PostgreSQL or SQLite", () => {
    for (const dialect of ["postgresql", "sqlite"] as const) {
      expect(collations(authorSlug, dialect), dialect).toEqual({});
      expect(collations(systemSlug, dialect), dialect).toEqual({});
    }
  });
});
