/**
 * A filter into a field group asks each kind of the field that has what it names: a field the kind
 * declares, a column every row has, or one a plugin contributed.
 */
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearActiveExtensionSchema,
  setActiveExtensionSchema,
} from "../../../schema/extension/active-schema";
import type { ExtensionSchema } from "../../../schema/extension/build-extension-schema";
import {
  prepareFilterCondition,
  type FilterConditionSources,
} from "../filter-condition";

const DECLARED: Record<string, { name: string; type: string }[]> = {
  hero: [
    { name: "heading", type: "text" },
    { name: "unitCost", type: "number" },
    { name: "inner", type: "component" },
  ],
  cta: [{ name: "label", type: "text" }],
};
const sources: FilterConditionSources = {
  getCollection: () =>
    Promise.resolve({
      tableName: "dc_pages",
      fields: [
        { name: "layout", type: "component", components: ["hero", "cta"] },
        { name: "mixed", type: "component", components: ["cta", "gone"] },
      ],
    }),
  getComponentTableName: slug => Promise.resolve(`t_${slug}`),
  getComponentFields: slug => Promise.resolve(DECLARED[slug] ?? null),
  adapter: { dialect: "postgresql" } as never,
};

/** The columns a filter on `key` compares, each with its table. */
async function compared(key: string): Promise<string[]> {
  const prepared = await prepareFilterCondition(
    { collectionName: "pages", filter: { [key]: { equals: "a" } } },
    sources
  );
  const condition = prepared.condition({ id: sql`"dc_pages"."id"` }, null);
  const query = new PgDialect().sqlToQuery(sql`${condition}`);
  return [...query.sql.matchAll(/AND (\S+) = \$\d+\s+\)/g)].map(
    match => match[1]
  );
}

afterEach(clearActiveExtensionSchema);

describe("a filter into a field group", () => {
  it("compares the column of each kind that has the field, in any spelling", async () => {
    expect(await compared("layout.heading")).toEqual(['"t_hero"."heading"']);
    expect(await compared("layout.UnitCost")).toEqual(['"t_hero"."unit_cost"']);
    expect(await compared("layout.label")).toEqual(['"t_cta"."label"']);
  });

  it("compares a column every row has, and one a plugin contributed", async () => {
    setActiveExtensionSchema("postgresql", {
      entityColumns: new Map([["t_cta", [{ name: "ref_code" }]]]),
    } as unknown as ExtensionSchema);

    expect(await compared("layout.createdAt")).toEqual([
      '"t_hero"."created_at"',
      '"t_cta"."created_at"',
    ]);
    expect(await compared("layout.refCode")).toEqual(['"t_cta"."ref_code"']);
  });

  it("keeps a kind whose fields aren't known", async () => {
    expect(await compared("mixed.heading")).toEqual(['"t_gone"."heading"']);
  });

  it("refuses a name no kind has a column for", async () => {
    for (const key of [
      "layout.title",
      "layout.inner",
      // What links a row to its entry is no field of it.
      "layout._parent_id",
      "layout._order",
    ]) {
      await expect(compared(key), key).rejects.toMatchObject({
        publicData: {
          errors: [{ path: `where.${key}`, code: "FILTER_UNKNOWN_FIELD" }],
        },
      });
    }
  });
});
