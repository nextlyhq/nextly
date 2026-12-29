/**
 * What the comparison before a rebuild of the media usage record calls a
 * difference between the project's code and the database, and what it does not.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import {
  compareDefinitions,
  differenceLine,
  fieldGroupsOfCollections,
  silentJsonFields,
  type DeclaredDefinition,
  type DefinitionKind,
  type StoredDefinition,
} from "../code-and-database";

const field = (name: string, more: Record<string, unknown> = {}) =>
  ({ name, type: "text", ...more }) as unknown as FieldConfig;

const KINDS: DefinitionKind[] = ["collection", "single", "field group"];

const declared = (
  kind: DefinitionKind,
  fields: FieldConfig[],
  slug = "posts"
): DeclaredDefinition => ({ kind, slug, fields });

const stored = (
  kind: DefinitionKind,
  fields: FieldConfig[],
  { slug = "posts", builder = false } = {}
): StoredDefinition => ({ kind, slug, fields, builder });

describe.each(KINDS)("a %s in the code and in the database", kind => {
  it("is no difference when both hold the same fields, in any order", () => {
    expect(
      compareDefinitions(
        [declared(kind, [field("title"), field("hero")])],
        [stored(kind, [field("hero"), field("title")])]
      )
    ).toEqual({ differences: [], notInCode: [] });
  });

  it("names a field only the code has, one only the database has, and one that differs", () => {
    const { differences } = compareDefinitions(
      [declared(kind, [field("title"), field("laptop_only"), field("body")])],
      [
        stored(kind, [
          field("title"),
          field("hero"),
          field("body", { type: "json" }),
        ]),
      ]
    );
    expect(differences.map(differenceLine)).toEqual([
      `${kind} \`posts\`: only in the code: \`laptop_only\`; only in the database: \`hero\`; different: \`body\``,
    ]);
  });

  it("names one the database does not hold", () => {
    const { differences } = compareDefinitions(
      [declared(kind, [field("title")])],
      []
    );
    expect(differences.map(differenceLine)).toEqual([
      `${kind} \`posts\`: only in the code`,
    ]);
  });

  it("is no difference when only the Schema Builder made it, and none when it was handed over", () => {
    expect(
      compareDefinitions(
        [declared(kind, [field("title")], "handed")],
        [
          stored(kind, [field("other")], { slug: "handed", builder: true }),
          stored(kind, [field("title")], { slug: "built", builder: true }),
        ]
      )
    ).toEqual({ differences: [], notInCode: [] });
  });

  it("is named apart, and no difference, when it came from code and this code does not declare it", () => {
    expect(compareDefinitions([], [stored(kind, [field("title")])])).toEqual({
      differences: [],
      notInCode: [{ kind, slug: "posts", jsonFields: [] }],
    });
  });
});

describe("a type only the database holds", () => {
  const withJson = [
    field("data", { type: "json" }),
    { type: "group", fields: [field("more", { type: "json" })] } as never,
    {
      type: "group",
      name: "seo",
      fields: [field("deep", { type: "json" })],
    } as never,
  ];

  it.each(["collection", "single"] as const)(
    "names a %s's json fields that code could name media for: those on its own row",
    kind => {
      expect(
        compareDefinitions([], [stored(kind, withJson)]).notInCode
      ).toEqual([{ kind, slug: "posts", jsonFields: ["data", "more"] }]);
    }
  );

  it("names none for a field group, whose json fields no code is asked about", () => {
    expect(
      compareDefinitions([], [stored("field group", withJson)]).notInCode
    ).toEqual([{ kind: "field group", slug: "posts", jsonFields: [] }]);
  });
});

describe("the fields compared", () => {
  it("leave out admin settings, which the record is not built from", () => {
    expect(
      compareDefinitions(
        [declared("collection", [field("title", { admin: { hidden: true } })])],
        [stored("collection", [field("title", { admin: { hidden: false } })])]
      ).differences
    ).toEqual([]);
  });

  it("read a stored function as the database holds it: not at all", () => {
    expect(
      compareDefinitions(
        [
          declared("collection", [
            field("data", { type: "json", mediaReferences: () => [] }),
          ]),
        ],
        [stored("collection", [field("data", { type: "json" })])]
      ).differences
    ).toEqual([]);
  });

  it("see a change inside a group, named or not, under the group", () => {
    const group = (inner: string, name?: string) =>
      ({
        type: "group",
        ...(name === undefined ? {} : { name }),
        fields: [field(inner)],
      }) as unknown as FieldConfig;
    const { differences } = compareDefinitions(
      [declared("collection", [group("a", "seo"), group("x")])],
      [stored("collection", [group("b", "seo"), group("y")])]
    );
    expect(differences[0]?.changed).toEqual([
      "seo",
      "(a group without a name)",
    ]);
  });

  it("tell a collection from a Single of the same slug", () => {
    const { differences } = compareDefinitions(
      [declared("single", [field("title")])],
      [stored("collection", [field("title")])]
    );
    expect(differences).toHaveLength(1);
  });
});

describe("what makes two fields different", () => {
  const compared = (code: FieldConfig, database: FieldConfig) =>
    compareDefinitions(
      [declared("collection", [code])],
      [stored("collection", [database])]
    ).differences.flatMap(each => each.changed);

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["a label", { label: "Heading" }, { label: "Title" }],
    ["a length", { maxLength: 80 }, { maxLength: 60 }],
    ["whether it is required", { required: true }, {}],
    ["whether it is unique", { unique: true }, {}],
    ["a validation", { validation: { pattern: undefined } }, {}],
    [
      "a choice's label",
      { type: "select", options: [{ label: "Red", value: "r" }] },
      { type: "select", options: [{ label: "Rot", value: "r" }] },
    ],
    ["`false` said or left out", { localized: false, hasMany: false }, {}],
    [
      "the order of its inner fields",
      { type: "group", fields: [field("a"), field("b")] },
      { type: "group", fields: [field("b"), field("a")] },
    ],
  ])("is not %s", (_what, code, database) => {
    expect(compared(field("f", code), field("f", database))).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["its type", { type: "upload" }, { type: "json" }],
    ["whether it is translated", { localized: true }, {}],
    ["whether it is stored", { virtual: true }, {}],
    [
      "whether a group is stored, by its own spelling",
      { type: "group", options: { virtual: true }, fields: [field("a")] },
      { type: "group", fields: [field("a")] },
    ],
    [
      "whether a field inside it is stored",
      { type: "group", fields: [field("a", { virtual: true })] },
      { type: "group", fields: [field("a")] },
    ],
    [
      "whether it holds several",
      { type: "upload", hasMany: true },
      { type: "upload" },
    ],
    [
      "what it relates to",
      { type: "relationship", relationTo: "media" },
      { type: "relationship", relationTo: "posts" },
    ],
    [
      "what a Builder-shaped relation targets",
      { type: "relationship", options: { target: "media" } },
      { type: "relationship", options: { target: "posts" } },
    ],
    [
      "which field groups it may hold",
      { type: "component", components: ["hero", "gallery"] },
      { type: "component", components: ["hero"] },
    ],
    [
      "a field inside it",
      { type: "group", fields: [field("a", { type: "upload" })] },
      { type: "group", fields: [field("a")] },
    ],
  ])("is %s", (_what, code, database) => {
    expect(compared(field("f", code), field("f", database))).toEqual(["f"]);
  });
});

describe("the field groups collections use", () => {
  const using = (...slugs: string[]) =>
    slugs.map(slug => field(slug, { type: "component", component: slug }));
  const of = (
    code: DeclaredDefinition[],
    database: StoredDefinition[]
  ): string[] =>
    [...fieldGroupsOfCollections(new Set(["posts"]), code, database)].sort();

  it("are those the code names and those the database names, at any depth, and no other's", () => {
    expect(
      of(
        [
          declared("collection", using("in_code")),
          declared("collection", using("of_pages"), "pages"),
          declared("single", using("of_single")),
          declared("field group", using("inner_code"), "in_code"),
        ],
        [
          stored("collection", [
            field("rows", {
              type: "repeater",
              fields: [
                field("zone", { type: "component", components: ["a", "b"] }),
              ],
            }),
          ]),
          stored("field group", using("inner_database"), { slug: "a" }),
          stored("field group", using("unused_inner"), { slug: "unused" }),
        ]
      )
    ).toEqual(["a", "b", "in_code", "inner_code", "inner_database"]);
  });

  it("end where a field group holds itself", () => {
    expect(
      of(
        [],
        [
          stored("collection", using("a")),
          stored("field group", using("b"), { slug: "a" }),
          stored("field group", using("a"), { slug: "b" }),
        ]
      )
    ).toEqual(["a", "b"]);
  });

  it("are the database's alone where the Schema Builder holds the type", () => {
    expect(
      of(
        [declared("collection", using("in_code"))],
        [stored("collection", using("built"), { builder: true })]
      )
    ).toEqual(["built"]);
  });
});

describe("the json fields the code names no media for", () => {
  const json = (name: string, more: Record<string, unknown> = {}) =>
    field(name, { type: "json", ...more });

  it("are those on a type's own row without `mediaReferences`", () => {
    const fields = [
      json("silent"),
      json("named", { mediaReferences: () => [] }),
      field("title"),
      field("", { type: "group", fields: [json("unnamed_group")] }),
      field("rows", { type: "repeater", fields: [json("inside")] }),
    ];
    expect(silentJsonFields(declared("collection", fields))).toEqual([
      "posts.silent",
      "posts.unnamed_group",
    ]);
    expect(silentJsonFields(declared("field group", fields))).toEqual([]);
  });
});
