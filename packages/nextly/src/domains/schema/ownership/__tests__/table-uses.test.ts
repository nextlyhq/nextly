/**
 * Who else uses a table a change would take, and which two fields share a link table by right. Read
 * from the field lists alone; what each change then does with the answer is the integration tests'.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import type { FieldOwner } from "../../../collections/services/collection-dependents";
import {
  areMirrored,
  collectionTables,
  judgeCompanions,
  linkTablesOf,
} from "../table-uses";

const linksTo = (target: string, name = "links", junctionTable?: string) => ({
  name,
  type: "relationship",
  options: {
    target,
    relationType: "manyToMany",
    ...(junctionTable === undefined ? {} : { junctionTable }),
  },
});

const collection = (
  entitySlug: string,
  fields: readonly unknown[] = [],
  table = `dc_${entitySlug}`
): FieldOwner => ({ entityType: "collection", entitySlug, table, fields });

const PAIRED = "dc_posts_dc_tags_links";

describe("who else uses a table", () => {
  /**
   * What is said to use each of `tables`, the link tables of something that goes. Their columns are
   * not known, so each that `others` name stays, with the use it is named by.
   */
  async function usedBy(
    tables: readonly string[],
    others: readonly FieldOwner[],
    identifierCase: "preserve" | "fold-ascii" = "preserve"
  ) {
    const { stays } = await judgeCompanions({
      going: [
        collection(
          "going",
          tables.map((table, index) =>
            linksTo("anything", `links${String(index)}`, table)
          )
        ),
      ],
      others,
      identifierCase,
      columnsOf: () => Promise.resolve(new Map()),
    });
    return stays;
  }

  it("is the entity whose own table it is", async () => {
    expect(
      await usedBy(
        ["dc_posts_locales"],
        [collection("old", [], "dc_posts_locales")]
      )
    ).toEqual(
      new Map([
        ["dc_posts_locales", { entityType: "collection", entitySlug: "old" }],
      ])
    );
  });

  it("is the entity whose translations table it is", async () => {
    expect(
      (await usedBy(["dc_posts_locales"], [collection("posts")])).get(
        "dc_posts_locales"
      )
    ).toEqual({ entityType: "collection", entitySlug: "posts" });
  });

  it.each(["collection", "single"] as const)(
    "is the field of a %s that keeps its links there",
    async entityType => {
      const owner = {
        entityType,
        entitySlug: "home",
        table: "the_home",
        fields: [linksTo("tags", "links", "shared")],
      };
      expect((await usedBy(["shared"], [owner])).get("shared")).toEqual({
        entityType,
        entitySlug: "home",
        field: "links",
      });
    }
  );

  it("is nobody for a field group's list, which its own rows hold", async () => {
    const group = {
      entityType: "fieldGroup" as const,
      entitySlug: "card",
      table: "fg_card",
      fields: [linksTo("tags", "links", "shared")],
    };
    expect(await usedBy(["shared"], [group])).toEqual(new Map());
  });

  it("names the entity whose own table it is before a field that uses it", async () => {
    expect(
      (
        await usedBy(
          ["dc_tags"],
          [
            collection("posts", [linksTo("pages", "links", "dc_tags")]),
            collection("tags"),
          ]
        )
      ).get("dc_tags")
    ).toEqual({ entityType: "collection", entitySlug: "tags" });
  });

  it("leaves out a table nobody else uses", async () => {
    expect(
      await usedBy(["dc_notes", "dc_notes_locales"], [collection("posts")])
    ).toEqual(new Map());
  });

  it("compares names by the server's rule for upper and lower case", async () => {
    const others = [
      collection("posts", [linksTo("tags", "links", "Shared_Links")]),
    ];
    expect((await usedBy(["shared_links"], others, "preserve")).size).toBe(0);
    expect(
      (await usedBy(["shared_links"], others, "fold-ascii")).get("shared_links")
        ?.field
    ).toBe("links");
  });

  it("refuses to answer where an entity's table is not known", async () => {
    const unknown = { entityType: "collection", entitySlug: "x", fields: [] };
    await expect(
      usedBy(["dc_y"], [unknown as unknown as FieldOwner])
    ).rejects.toThrow(NextlyError);
  });
});

describe("two fields sharing a link table by right", () => {
  /** The link tables of the first field of each of two collections. */
  function linksOf(a: FieldOwner, b: FieldOwner) {
    const tables = collectionTables([a, b]);
    return [linkTablesOf(a, tables)[0], linkTablesOf(b, tables)[0]] as const;
  }

  it("are of one name in two collections that point at each other", () => {
    const [a, b] = linksOf(
      collection("posts", [linksTo("tags")]),
      collection("tags", [linksTo("posts")])
    );
    expect(a.table).toBe(PAIRED);
    expect(b.table).toBe(PAIRED);
    expect(areMirrored(a, b)).toBe(true);
  });

  it("may have the table named by hand", () => {
    const [a, b] = linksOf(
      collection("posts", [linksTo("tags", "links", "shared")]),
      collection("tags", [linksTo("posts", "links", "shared")])
    );
    expect(areMirrored(a, b)).toBe(true);
  });

  it("may be of a collection that kept its table through a rename", () => {
    const [a, b] = linksOf(
      collection("posts", [linksTo("labels", "links", "shared")]),
      collection("labels", [linksTo("posts", "links", "shared")], "dc_labels")
    );
    expect(areMirrored(a, b)).toBe(true);
  });

  it.each([
    [
      "have other names",
      collection("posts", [linksTo("tags", "links", "shared")]),
      collection("tags", [linksTo("posts", "others", "shared")]),
    ],
    [
      "both point at a third",
      collection("posts", [linksTo("tags", "links", "shared")]),
      collection("pages", [linksTo("tags", "links", "shared")]),
    ],
    [
      "name their entries by columns that differ",
      collection(
        "blog-posts",
        [linksTo("tags", "links", "shared")],
        "dc_blog_posts"
      ),
      collection("tags", [linksTo("blog-posts", "links", "shared")]),
    ],
    [
      "keep their links in two tables",
      collection("posts", [linksTo("tags", "links", "one")]),
      collection("tags", [linksTo("posts", "links", "two")]),
    ],
  ])("are not two that %s", (_why, one, other) => {
    const [a, b] = linksOf(one, other);
    expect(areMirrored(a, b)).toBe(false);
  });

  it("may point at each other by `relationTo` where `options` names no target", () => {
    const pointing = (target: string) => ({
      name: "links",
      type: "relationship",
      relationTo: target,
      options: { relationType: "manyToMany" },
    });
    const [a, b] = linksOf(
      collection("posts", [pointing("tags")]),
      collection("tags", [pointing("posts")])
    );
    expect(a.table).toBe(PAIRED);
    expect(areMirrored(a, b)).toBe(true);
  });

  it("is never one field and itself", () => {
    const self = collection("people", [linksTo("people", "friends")]);
    const [link] = linkTablesOf(self, collectionTables([self]));
    expect(areMirrored(link, link)).toBe(false);
  });
});

describe("a link table that one who goes and one who stays both name", () => {
  const posts = collection("posts", [linksTo("tags", "links", "shared")]);
  const pages = collection("pages", [linksTo("tags", "links", "shared")]);
  const used = {
    entityType: "collection",
    entitySlug: "posts",
    field: "links",
  };

  /** What becomes of `shared` when PAGES goes, its columns in the database being `columns`. */
  async function judged(
    columns: readonly string[] | undefined,
    others: readonly FieldOwner[] = [posts, collection("tags")]
  ) {
    const columnsOf = vi.fn(() =>
      Promise.resolve(
        new Map(columns === undefined ? [] : [["shared", columns] as const])
      )
    );
    const { stays, goes, unclear } = await judgeCompanions({
      going: [pages],
      others,
      identifierCase: "preserve",
      columnsOf,
    });
    return {
      stays: Object.fromEntries(stays),
      goes: Object.fromEntries(goes),
      unclear: [...unclear],
      asked: columnsOf.mock.calls.length,
    };
  }

  it("stays where it has the columns of the field that stays", async () => {
    expect(
      await judged(["id", "posts_id", "tags_id", "created_at"])
    ).toMatchObject({ stays: { shared: used }, goes: {}, unclear: [] });
  });

  it("goes where it has only the columns of what goes, and says who named it", async () => {
    expect(
      await judged(["id", "pages_id", "tags_id", "created_at"])
    ).toMatchObject({ stays: {}, goes: { shared: used }, unclear: [] });
  });

  it("stays where it has the columns of both", async () => {
    expect(
      await judged(["id", "pages_id", "posts_id", "tags_id"])
    ).toMatchObject({ stays: { shared: used }, goes: {}, unclear: [] });
  });

  it.each([
    ["can't be read", undefined],
    ["are neither's", ["id", "left", "right"]],
    ["are only one of each", ["id", "tags_id"]],
  ])("stays, as not known, where its columns %s", async (_why, columns) => {
    expect(await judged(columns)).toMatchObject({
      stays: { shared: used },
      goes: {},
      unclear: ["shared"],
    });
  });

  it("is told by columns the database answers under the name in another case", async () => {
    const { stays, unclear } = await judgeCompanions({
      going: [collection("pages", [linksTo("tags", "links", "MyLinks")])],
      others: [collection("posts", [linksTo("tags", "links", "MyLinks")])],
      identifierCase: "fold-ascii",
      columnsOf: () =>
        Promise.resolve(new Map([["mylinks", ["id", "posts_id", "tags_id"]]])),
    });
    expect(stays.get("MyLinks")).toEqual(used);
    expect([...unclear]).toEqual([]);
  });

  it.each([
    ["stays", ["id", "posts_id", "tags_id"]],
    ["goes", ["id", "pages_id", "tags_id"]],
  ] as const)(
    "%s under every spelling the fields of what goes have for it",
    async (fate, columns) => {
      const judgement = await judgeCompanions({
        going: [
          collection("pages", [
            linksTo("tags", "links", "MyLinks"),
            linksTo("tags", "more", "mylinks"),
          ]),
        ],
        others: [collection("posts", [linksTo("tags", "links", "MYLINKS")])],
        identifierCase: "fold-ascii",
        columnsOf: () => Promise.resolve(new Map([["mylinks", columns]])),
      });
      // Each step looks a table up as the field it is at spells it.
      expect(Object.fromEntries(judgement[fate])).toEqual({
        MyLinks: used,
        mylinks: used,
      });
    }
  );

  it("goes as the translations table of what goes, which a field only names", async () => {
    const { stays, goes } = await judgeCompanions({
      going: [collection("pages")],
      others: [
        collection("posts", [linksTo("tags", "links", "dc_pages_locales")]),
      ],
      identifierCase: "preserve",
      columnsOf: () =>
        Promise.resolve(
          new Map([["dc_pages_locales", ["_parent", "_locale", "body"]]])
        ),
    });
    expect(stays.size).toBe(0);
    expect(goes.get("dc_pages_locales")).toEqual(used);
  });

  it("names, of several that stay, the one whose columns it has", async () => {
    const notes = collection("notes", [linksTo("tags", "marks", "shared")]);
    expect(
      await judged(["id", "notes_id", "tags_id"], [posts, notes])
    ).toMatchObject({
      stays: { shared: { entitySlug: "notes", field: "marks" } },
      unclear: [],
    });
  });

  it("stays as another's own table whatever its columns, which are not asked for", async () => {
    expect(
      await judged(
        ["id", "pages_id", "tags_id"],
        [posts, collection("old", [], "shared")]
      )
    ).toEqual({
      stays: { shared: { entityType: "collection", entitySlug: "old" } },
      goes: {},
      unclear: [],
      asked: 0,
    });
  });

  it("asks nothing of the database where nothing is shared", async () => {
    expect(await judged([], [collection("tags")])).toEqual({
      stays: {},
      goes: {},
      unclear: [],
      asked: 0,
    });
  });
});
