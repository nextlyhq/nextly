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
  copyableBodyOf,
  declaredBodyOf,
  keysNoUpdateStores,
  refuseUnknownFields,
  restorableRowOf,
  rowByColumn,
  settleColumnNames,
  stripImmutableSystemFields,
  writableBodyOf,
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

describe("a create's names", () => {
  const DECLARED = [
    ...FIELDS,
    { name: "metaTitle", type: "text" },
    { name: "cover_image", type: "text" },
  ];
  const body = (data: Record<string, unknown>) =>
    declaredBodyOf(data, "collection", DECLARED, "dc_cards");
  const settled = (data: Record<string, unknown>, handed: string[] = []) => {
    settleColumnNames(
      data,
      "collection",
      DECLARED,
      "dc_cards",
      new Set(handed)
    );
    return data;
  };
  const refusedKeys = (work: () => unknown): string[] => {
    try {
      work();
    } catch (error) {
      const { publicData } = error as {
        publicData?: { errors?: { path: string; code: string }[] };
      };
      return (publicData?.errors ?? []).map(i => `${i.path}:${i.code}`);
    }
    return [];
  };

  it("takes any spelling of one field's column as that field, and hands back a body of declared names as it is", () => {
    const own = { metaTitle: "a", cover_image: "b", status: "draft" };
    expect(body(own)).toBe(own);
    expect(body({ meta_title: "a", coverImage: "b" })).toEqual({
      metaTitle: "a",
      cover_image: "b",
    });
    expect(body({ _metaTitle: "a", Body: 1 })).toEqual({
      metaTitle: "a",
      body: 1,
    });
  });

  it("refuses a second spelling of a field and another spelling of a name the server keeps", () => {
    expect(
      refusedKeys(() => body({ metaTitle: "a", meta_title: "a" }))
    ).toEqual(["meta_title:UNKNOWN_FIELD"]);
    expect(
      refusedKeys(() => body({ _metaTitle: "a", meta_title: "a" }))
    ).toEqual(["meta_title:UNKNOWN_FIELD"]);
    expect(
      refusedKeys(() =>
        body({ Status: 1, _status: 1, Id: 1, _Rev: 1, _locale: 1, _parent: 1 })
      )
    ).toEqual([
      "Status:UNKNOWN_FIELD",
      "_status:UNKNOWN_FIELD",
      "Id:UNKNOWN_FIELD",
      "_Rev:UNKNOWN_FIELD",
      "_locale:UNKNOWN_FIELD",
      "_parent:UNKNOWN_FIELD",
    ]);
  });

  it("hands on a name that is nobody's, and refuses it once no hook took it out", () => {
    const data = { metaTitle: "a", captchaToken: "x", locale: "y", rev: 1 };
    expect(body(data)).toBe(data);
    const left = () =>
      refuseUnknownFields(data, "collection", DECLARED, "dc_cards");
    expect(refusedKeys(left)).toEqual([
      "captchaToken:UNKNOWN_FIELD",
      "locale:UNKNOWN_FIELD",
      "rev:UNKNOWN_FIELD",
    ]);
    expect(
      refusedKeys(() =>
        refuseUnknownFields(
          { metaTitle: "a", status: "draft", createdAt: 1 },
          "collection",
          DECLARED,
          "dc_cards"
        )
      )
    ).toEqual([]);
  });

  it("refuses a spelling two declared fields share", () => {
    expect(
      refusedKeys(() =>
        declaredBodyOf(
          { Same: "a" },
          "collection",
          [
            { name: "same", type: "text" },
            { name: "_same", type: "text" },
          ],
          "dc_cards"
        )
      )
    ).toEqual(["Same:UNKNOWN_FIELD"]);
  });

  it("takes a column's name as the field `Status` that is stored there", () => {
    const fields = [...FIELDS, { name: "Status", type: "text" }];
    const of = (data: Record<string, unknown>, declared: object[] = fields) =>
      declaredBodyOf(data, "collection", declared, "dc_cards");
    expect(of({ status: "a" })).toEqual({ Status: "a" });
    expect(of({ Status: "a" })).toEqual({ Status: "a" });
    expect(refusedKeys(() => of({ status: "a", Status: "b" }))).toEqual([
      "status:UNKNOWN_FIELD",
    ]);
    expect(
      refusedKeys(() =>
        writableBodyOf({ status: "a" }, "collection", fields, "dc_cards")
      )
    ).toEqual(["status:UNKNOWN_FIELD"]);
    const left: Record<string, unknown> = { status: "a" };
    settleColumnNames(left, "collection", fields, "dc_cards", new Set());
    expect(left).toEqual({ Status: "a" });
    expect(
      copyableBodyOf({ Status: "a", title: "b" }, "collection", fields)
    ).toEqual({ Status: "a", title: "b" });
    // Declared by the column's own name, or with no column of its own, `status` is `status`.
    for (const other of [
      { name: "status", type: "text" },
      { name: "Status", type: "text", virtual: true },
      { name: "statUs", type: "text" },
    ]) {
      expect(of({ status: "a" }, [...FIELDS, other])).toEqual({ status: "a" });
    }
  });

  it("keeps what a body holds under a symbol", () => {
    const mark = Symbol("mark");
    expect(body({ [mark]: 1, meta_title: "a", _translations: {} })).toEqual({
      [mark]: 1,
      metaTitle: "a",
    });
  });

  it("leaves out of a copy what no field declares", () => {
    expect(
      copyableBodyOf(
        { metaTitle: "a", timesRead: 3, status: "draft" },
        "collection",
        DECLARED
      )
    ).toEqual({ metaTitle: "a", status: "draft" });
  });

  it("puts what a hook leaves under the name its column goes by", () => {
    expect(
      settled({ meta_title: "a", Status: "published", Id: "x", other: 1 })
    ).toEqual({ metaTitle: "a", status: "published", other: 1 });
  });

  it("lets a hook's value stand where the row would have kept it, over a sent one or a default", () => {
    expect(settled({ metaTitle: "a", meta_title: "b" }, ["metaTitle"])).toEqual(
      { metaTitle: "b" }
    );
    expect(settled({ meta_title: "b", metaTitle: "a" }, ["metaTitle"])).toEqual(
      { metaTitle: "a" }
    );
    expect(settled({ status: "draft", Status: "published" })).toEqual({
      status: "published",
    });
  });

  it("refuses a spelling the hooks were handed beside the field's own name, and takes it alone", () => {
    const handed = ["metaTitle", "meta_title", "Status"];
    expect(
      refusedKeys(() => settled({ metaTitle: "a", meta_title: "b" }, handed))
    ).toEqual(["meta_title:UNKNOWN_FIELD"]);
    // The hook set the field; the other spelling was there before it.
    expect(
      refusedKeys(() => settled({ Status: "published", status: "x" }, handed))
    ).toEqual(["Status:UNKNOWN_FIELD"]);
    expect(settled({ meta_title: "b" }, handed)).toEqual({ metaTitle: "b" });
  });

  it("shapes a row by column and never writes one key over another", () => {
    const row = (values: Record<string, unknown>) =>
      rowByColumn(values, "collection", [
        ...DECLARED,
        { name: "subtitle", type: "text" },
        { name: "subTitle", type: "text" },
      ]);
    expect(row({ metaTitle: "a", created_at: 1 })).toEqual({
      meta_title: "a",
      created_at: 1,
    });
    expect(refusedKeys(() => row({ metaTitle: "a", meta_title: "b" }))).toEqual(
      ["meta_title:UNKNOWN_FIELD"]
    );
    expect(
      refusedKeys(() => row({ status: "draft", STATUS: "published" }))
    ).toEqual(["STATUS:UNKNOWN_FIELD"]);
    // Two fields told apart by a capital alone have a column each, in either order.
    const both = { subtitle: "a", sub_title: "b" };
    expect(row({ subtitle: "a", subTitle: "b" })).toEqual(both);
    expect(row({ subTitle: "b", subtitle: "a" })).toEqual(both);
  });
});
