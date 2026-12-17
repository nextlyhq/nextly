/**
 * Which keys of an update's data no update stores: the row strip's, less a
 * field the update keeps in a table of its own. Judged by own keys, so a key
 * spelt like an inherited property of an object is classified like any other.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  clearActiveExtensionSchema,
  setActiveExtensionSchema,
} from "../domains/schema/extension/active-schema";
import { buildExtensionSchema } from "../domains/schema/extension/build-extension-schema";
import { col } from "../domains/schema/extension/dsl";

import {
  keysNoUpdateStores,
  restorableRowOf,
  stripImmutableSystemFields,
} from "./immutable-system-fields";

/** A collection's fields: a column, a virtual field, a field group, a many-to-many. */
const FIELDS = [
  { name: "body", type: "json" },
  { name: "toString", type: "text", virtual: true },
  { name: "heroBlock", type: "component" },
  {
    name: "tags",
    type: "relationship",
    options: { relationType: "manyToMany" },
  },
];

describe("the keys no update stores", () => {
  it("names an immutable system column and a field stored nowhere, one spelt like an inherited property too", () => {
    const keys = keysNoUpdateStores(
      { body: {}, updatedAt: "2026-01-01", toString: 1 },
      "collection",
      "dc_cards",
      FIELDS
    );
    expect([...keys].sort()).toEqual(["toString", "updatedAt"]);
  });

  it("names another spelling of a field kept in its own table, which no write path takes out", () => {
    expect(
      keysNoUpdateStores(
        { body: {}, hero_block: { body: "hi" } },
        "collection",
        "dc_cards",
        FIELDS
      )
    ).toEqual(["hero_block"]);
  });

  it("leaves out a field group and a many-to-many, which the update stores in their own tables", () => {
    expect(
      keysNoUpdateStores(
        { body: {}, heroBlock: { body: "hi" }, tags: ["t1"] },
        "collection",
        "dc_cards",
        FIELDS
      )
    ).toEqual([]);
  });

  it("CONTROL: the row strip itself does take the field group and the many-to-many out", () => {
    expect(
      Object.keys(
        stripImmutableSystemFields(
          { body: {}, heroBlock: { body: "hi" }, tags: ["t1"] },
          "collection",
          "dc_cards",
          FIELDS
        )
      )
    ).toEqual(["body"]);
  });
});

/** Every system column a restore carries back, as a collection entry's row holds it. */
const RESTORED_SYSTEM = {
  id: "0b7f3a52-6c1e-4d3a-9f0e-2a4b6c8d0e1f",
  created_at: new Date("2024-03-01T10:00:00.000Z"),
  updated_at: new Date("2024-04-02T11:30:00.000Z"),
  created_by: "user-1",
  status: "published",
  first_published_at: new Date("2024-03-05T09:00:00.000Z"),
  _revision: 7,
  _changed_by_kind: "user",
  _changed_by_id: "user-2",
  _changed_by_principal_kind: "user",
  _changed_at: new Date("2024-04-02T11:30:00.000Z"),
};

/** Puts a column a schema hook contributes to `dc_cards` in the active schema. */
async function contributeColumn(): Promise<void> {
  const schema = await buildExtensionSchema({
    dialect: "sqlite",
    coreTableNames: ["users", "media"],
    entities: [
      {
        name: "dc_cards",
        slug: "cards",
        entityKind: "collection",
        columns: [
          { name: "id", kind: "varchar", nullable: false },
          { name: "body", kind: "text", nullable: true },
        ],
      },
    ],
    pluginPrefixes: new Map(),
    plugins: [],
    app: {
      owner: { kind: "app" },
      extend: [
        ({ schema: draft }) => {
          draft.extendTable("dc_cards", {
            columns: { searchVector: col.text({ nullable: true }) },
          });
        },
      ],
    },
  });
  setActiveExtensionSchema("sqlite", schema);
}

describe("the row a restore writes", () => {
  afterEach(() => {
    clearActiveExtensionSchema();
  });

  it("keeps every system column as given, where a person's write decides them itself", () => {
    const row = restorableRowOf(
      { ...RESTORED_SYSTEM, body: "kept" },
      "collection",
      "dc_cards",
      FIELDS
    );
    expect(row).toEqual({ ...RESTORED_SYSTEM, body: "kept" });
  });

  it("CONTROL: a person's write strips the same system columns, as before", () => {
    const row = stripImmutableSystemFields(
      { ...RESTORED_SYSTEM, body: "kept" },
      "collection",
      "dc_cards",
      FIELDS
    );
    expect(Object.keys(row).sort()).toEqual(["body", "status"]);
  });

  it("drops the keys that say how a person's write is judged, which name no column", () => {
    const row = restorableRowOf(
      { body: "kept", _rev: "3", _overwrite: true, _restoredFrom: 2 },
      "collection",
      "dc_cards",
      FIELDS
    );
    expect(row).toEqual({ body: "kept" });
  });

  it("drops a field with no column on the row: a virtual one, a field group, a many-to-many", () => {
    const row = restorableRowOf(
      {
        body: "kept",
        toString: 1,
        heroBlock: { body: "hi" },
        tags: ["t1"],
      },
      "collection",
      "dc_cards",
      FIELDS
    );
    expect(row).toEqual({ body: "kept" });
  });

  it("drops a column a schema hook contributed to the table, in either spelling", async () => {
    await contributeColumn();
    const row = restorableRowOf(
      { body: "kept", searchVector: "a", search_vector: "b" },
      "collection",
      "dc_cards",
      FIELDS
    );
    expect(row).toEqual({ body: "kept" });
  });

  it("keeps a Single's own `created_by` field, which is no system column there", () => {
    const row = restorableRowOf(
      { created_by: "Sara", body: "kept" },
      "single",
      "single_site",
      [...FIELDS, { name: "created_by", type: "text" }]
    );
    expect(row).toEqual({ created_by: "Sara", body: "kept" });
  });
});
