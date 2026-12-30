/**
 * What a type change makes of what its column carries, decided from the change alone: the
 * default it carries over, the unique keys the pair's rule would compare otherwise on each
 * database, what the pair itself removes, and what a person can do about each element by who holds
 * it. The live table's part (the repair plan, the owners' rows) is the integration suite's.
 */
import { describe, expect, it } from "vitest";

import type { FieldDefinition } from "../../../../../schemas/dynamic-collections";
import type { SupportedDialect } from "../../../services/field-column-descriptor";
import {
  carriedDefaultBlock,
  removedWithTheChange,
  typeChangeFix,
  uniqueKeyBlocks,
  uniqueKeysOn,
} from "../column-carries";
import { fieldTypeOnDialect } from "../field-type";
import type { FieldTypeChange } from "../field-type-changes";

const f = (name: string, type: string, extra: object = {}) =>
  ({ name, type, ...extra }) as unknown as FieldDefinition;

/** `from` becoming `to` on `dialect`, as the save pairs them. */
function changeOf(
  from: FieldDefinition,
  to: FieldDefinition,
  dialect: SupportedDialect = "postgresql"
): FieldTypeChange {
  return {
    from,
    to,
    fromType: fieldTypeOnDialect(from, dialect, "collection"),
    toType: fieldTypeOnDialect(to, dialect, "collection"),
  };
}

describe("the default a type change carries over", () => {
  it("blocks a default the pair's rule would lose, naming it", () => {
    const block = carriedDefaultBlock(
      changeOf(
        f("v", "text", { defaultValue: "nope" }),
        f("v", "email", { defaultValue: "nope" })
      )
    );
    expect(block).toMatchObject({
      property: "default",
      name: "v",
      owner: "the field",
    });
    expect(block?.reason).toMatch(/"nope".*lost/);
  });

  it("lets a default the pair's rule converts or keeps go ahead", () => {
    expect(
      carriedDefaultBlock(
        changeOf(
          f("v", "text", { defaultValue: "a@x.io" }),
          f("v", "email", { defaultValue: "a@x.io" })
        )
      )
    ).toBeNull();
  });

  it("carries nothing where the save gives the field another default, or none", () => {
    const from = f("v", "text", { defaultValue: "nope" });
    expect(
      carriedDefaultBlock(
        changeOf(from, f("v", "email", { defaultValue: "a@x.io" }))
      )
    ).toBeNull();
    expect(carriedDefaultBlock(changeOf(from, f("v", "email")))).toBeNull();
  });
});

describe("a unique key the pair's rule would compare otherwise", () => {
  const toJson = (dialect: SupportedDialect) =>
    changeOf(
      f("v", "text", { unique: true }),
      f("v", "json", { unique: true }),
      dialect
    );

  it("blocks a unique text becoming JSON on SQLite, which compares each value's writing", () => {
    const [block] = uniqueKeyBlocks(
      toJson("sqlite"),
      "sqlite",
      ["uq_v"],
      undefined
    );
    expect(block).toMatchObject({ property: "unique index", name: "uq_v" });
    expect(block.reason).toMatch(/writing/);
  });

  it("keeps it on PostgreSQL under a deterministic collation, and blocks it under a nondeterministic one, naming it", () => {
    const change = toJson("postgresql");
    expect(
      uniqueKeyBlocks(change, "postgresql", ["uq_v"], {
        name: "default",
        deterministic: true,
      })
    ).toEqual([]);
    const [block] = uniqueKeyBlocks(change, "postgresql", ["uq_v"], {
      name: "ci",
      deterministic: false,
    });
    expect(block.reason).toMatch(/collation ci/);
  });

  it("leaves MySQL's own refusals to the plan, and asks nothing where no unique key is held", () => {
    expect(
      uniqueKeyBlocks(toJson("mysql"), "mysql", ["uq_v"], undefined)
    ).toEqual([]);
    expect(uniqueKeyBlocks(toJson("sqlite"), "sqlite", [], undefined)).toEqual(
      []
    );
  });

  it("finds the unique keys over the column alone, never one on an expression", () => {
    expect(
      uniqueKeysOn(
        {
          name: "dc_x",
          columns: [],
          indexes: [
            { name: "uq_v", columns: ["v"], unique: true },
            { name: "idx_v", columns: ["v"], unique: false },
            { name: "uq_w", columns: ["w"], unique: true },
            {
              name: "uq_expr",
              columns: [],
              unique: true,
              expression: "lower(v)",
            },
          ],
        },
        "V"
      )
    ).toEqual(["uq_v"]);
  });
});

describe("what the pair itself removes", () => {
  const live = {
    foreignKeys: new Set(["fk_v"]),
    uniqueKeys: new Set(["uq_v"]),
  };
  const key = (name: string) => ({
    property: "key" as const,
    name,
    reason: "",
    ownerCan: "",
  });

  it("names a relationship's foreign key once it keeps several targets as a list", () => {
    const change = changeOf(
      f("v", "relationship", { relationTo: "posts" }),
      f("v", "relationship", { relationTo: "posts", hasMany: true })
    );
    expect(removedWithTheChange(change, key("fk_v"), live)).toBe(true);
    // Another key on the column is not the relationship's own.
    expect(removedWithTheChange(change, key("fk_other"), live)).toBe(false);
  });

  it("names a one-to-one's uniqueness once it is one no more", () => {
    const change = changeOf(
      f("v", "relationship", {
        relationTo: "posts",
        options: { relationType: "oneToOne" },
      }),
      f("v", "relationship", {
        relationTo: "posts",
        options: { relationType: "manyToOne" },
      })
    );
    expect(removedWithTheChange(change, key("uq_v"), live)).toBe(true);
  });

  it("names a list's plain index, and blocks on a text's own unique key", () => {
    const toList = changeOf(f("v", "text"), f("v", "chips"));
    expect(
      removedWithTheChange(
        toList,
        { property: "index", name: "idx_v", reason: "", ownerCan: "" },
        live
      )
    ).toBe(true);
    expect(
      removedWithTheChange(
        changeOf(
          f("v", "text", { unique: true }),
          f("v", "json", { unique: true })
        ),
        key("uq_v"),
        live
      )
    ).toBe(false);
  });
});

describe("what a person can do about an element, by who holds it", () => {
  it("sends the field's own setting to the person, another owner's to that owner, and an unrecorded one to a migration", () => {
    expect(typeChangeFix("unique index", "the field")).toMatch(
      /turn off Unique/
    );
    expect(typeChangeFix("index", "the plugin 'seo'")).toMatch(
      /ask the plugin 'seo'/
    );
    expect(typeChangeFix("trigger", "no owner Nextly records")).toMatch(
      /migration written by hand/
    );
  });
});
