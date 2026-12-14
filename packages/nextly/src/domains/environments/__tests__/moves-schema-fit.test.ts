/**
 * Whether a site has everything a copy's content needs, read from two schema
 * descriptions shaped as an archive's schema part is.
 *
 * Each gap case has its control beside it: the same descriptions with the
 * gap closed fit, so a check that refused everything would fail there.
 */
import { describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { NextlyError } from "../../../errors/nextly-error";
import type { ArchiveManifest } from "../../data/archive/schemas/manifest";
import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../i18n/per-language-storage";
import {
  assertSchemaFits,
  carriedEntities,
  schemaGaps,
  type DescribedSchema,
} from "../moves/schema-fit";

// Every installation keeps its translatable text per language, so this
// check is read on that layout, as a site runs it.
perLanguageStorageSuite();

type Entity = DescribedSchema["collections"][number];

function entity(slug: string, fields: unknown[]): Entity {
  return {
    slug,
    schemaHash: null,
    localized: false,
    status: false,
    versions: false,
    fields: fields as Entity["fields"],
  };
}

function schema(parts: Partial<DescribedSchema>): DescribedSchema {
  return { collections: [], singles: [], fieldGroups: [], ...parts };
}

const TITLE = { name: "title", type: "text" };
const SUBTITLE = { name: "subtitle", type: "text" };

const POSTS_ONLY = { collections: ["posts"], singles: [] };

describe("what a copy's content needs of the target's schema", () => {
  it("is every field the copy describes, so a field added on the source only is a gap", () => {
    const copy = schema({ collections: [entity("posts", [TITLE, SUBTITLE])] });
    expect(
      schemaGaps({
        copy,
        target: schema({ collections: [entity("posts", [TITLE])] }),
        carried: POSTS_ONLY,
      })
    ).toEqual([{ kind: "collection", slug: "posts", field: "subtitle" }]);
    // The control: the target that has the field fits.
    expect(schemaGaps({ copy, target: copy, carried: POSTS_ONLY })).toEqual([]);
  });

  it("is not a field the target has and the copy lacks", () => {
    expect(
      schemaGaps({
        copy: schema({ collections: [entity("posts", [TITLE])] }),
        target: schema({ collections: [entity("posts", [TITLE, SUBTITLE])] }),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
  });

  it("names a collection or Single the target lacks as a whole", () => {
    const copy = schema({
      collections: [entity("posts", [TITLE])],
      singles: [entity("home", [TITLE])],
    });
    expect(
      schemaGaps({
        copy,
        target: schema({}),
        carried: { collections: ["posts"], singles: ["home"] },
      })
    ).toEqual([
      { kind: "collection", slug: "posts" },
      { kind: "single", slug: "home" },
    ]);
  });

  it("counts only what the copy carries content for", () => {
    const copy = schema({ collections: [entity("posts", [TITLE, SUBTITLE])] });
    const target = schema({ collections: [entity("posts", [TITLE])] });
    expect(
      schemaGaps({ copy, target, carried: { collections: [], singles: [] } })
    ).toEqual([]);
    expect(schemaGaps({ copy, target, carried: POSTS_ONLY })).toHaveLength(1);
  });

  it("names a field both have under another type, with each side's type", () => {
    expect(
      schemaGaps({
        copy: schema({
          collections: [entity("posts", [{ name: "rank", type: "number" }])],
        }),
        target: schema({
          collections: [entity("posts", [{ name: "rank", type: "text" }])],
        }),
        carried: POSTS_ONLY,
      })
    ).toEqual([
      {
        kind: "collection",
        slug: "posts",
        field: "rank",
        types: { copy: "number", target: "text" },
      },
    ]);
  });

  it("reads inside groups and repeaters, and a nameless group's fields where it keeps them", () => {
    const copy = schema({
      collections: [
        entity("posts", [
          { name: "hero", type: "group", fields: [TITLE, SUBTITLE] },
          { name: "lines", type: "repeater", fields: [TITLE, SUBTITLE] },
          { type: "group", fields: [SUBTITLE] },
        ]),
      ],
    });
    const target = schema({
      collections: [
        entity("posts", [
          { name: "hero", type: "group", fields: [TITLE] },
          { name: "lines", type: "repeater", fields: [TITLE] },
        ]),
      ],
    });
    expect(
      schemaGaps({ copy, target, carried: POSTS_ONLY }).map(gap => gap.field)
    ).toEqual(["hero.subtitle", "lines.subtitle", "subtitle"]);
  });

  it("reads the field groups a carried entity uses, each once however deep, under either spelling", () => {
    const copy = schema({
      collections: [
        entity("posts", [
          { name: "card", type: "component", component: "card" },
          { name: "zone", type: "fieldGroup", components: ["card", "quote"] },
        ]),
      ],
      fieldGroups: [
        entity("card", [
          TITLE,
          SUBTITLE,
          { name: "inner", type: "component", component: "card" },
        ]),
        entity("quote", [TITLE]),
      ],
    });
    const target = schema({
      collections: [
        entity("posts", [
          { name: "card", type: "fieldGroup", component: "card" },
          { name: "zone", type: "component", components: ["card", "quote"] },
        ]),
      ],
      fieldGroups: [
        entity("card", [
          TITLE,
          { name: "inner", type: "component", component: "card" },
        ]),
      ],
    });
    expect(schemaGaps({ copy, target, carried: POSTS_ONLY })).toEqual([
      { kind: "field group", slug: "card", field: "subtitle" },
      { kind: "field group", slug: "quote" },
    ]);
  });

  it("reads a field's field groups under every spelling a stored definition uses", () => {
    const copy = schema({
      collections: [
        entity("posts", [
          { name: "card", type: "fieldGroup", fieldGroup: "card" },
          { name: "quotes", type: "component", fieldGroups: ["quote"] },
          { name: "cta", type: "component", componentSlug: "cta" },
        ]),
      ],
      fieldGroups: [
        entity("card", [TITLE]),
        entity("quote", [TITLE]),
        entity("cta", [TITLE]),
      ],
    });
    const target = schema({
      collections: [copy.collections[0]],
      fieldGroups: [],
    });
    expect(schemaGaps({ copy, target, carried: POSTS_ONLY })).toEqual([
      { kind: "field group", slug: "card" },
      { kind: "field group", slug: "quote" },
      { kind: "field group", slug: "cta" },
    ]);
    // The control: a target with the three field groups fits.
    expect(schemaGaps({ copy, target: copy, carried: POSTS_ONLY })).toEqual([]);
  });

  it("names a field of field groups whose target takes fewer of them, though every group exists there", () => {
    const groups = [entity("hero", [TITLE]), entity("cta", [TITLE])];
    const layout = (components: string[]) =>
      schema({
        collections: [
          entity("posts", [{ name: "layout", type: "component", components }]),
        ],
        fieldGroups: groups,
      });
    const copy = layout(["hero", "cta"]);
    expect(
      schemaGaps({ copy, target: layout(["cta"]), carried: POSTS_ONLY })
    ).toEqual([
      {
        kind: "collection",
        slug: "posts",
        field: "layout",
        fieldGroups: ["hero"],
      },
    ]);
    expect(() =>
      assertSchemaFits({ copy, target: layout(["cta"]), carried: POSTS_ONLY })
    ).toThrow(/doesn't take the field group "hero" here/);
    // The control: a target taking the same groups, in another order, fits.
    expect(
      schemaGaps({ copy, target: layout(["cta", "hero"]), carried: POSTS_ONLY })
    ).toEqual([]);
  });

  it("names a field holding one value on one side and a list on the other", () => {
    const posts = (repeatable: boolean, hasMany: boolean) =>
      schema({
        collections: [
          entity("posts", [
            { name: "cards", type: "component", component: "card", repeatable },
            { name: "tags", type: "relationship", relationTo: "tags", hasMany },
          ]),
        ],
        fieldGroups: [entity("card", [TITLE])],
      });
    const copy = posts(true, false);
    expect(
      schemaGaps({ copy, target: posts(false, true), carried: POSTS_ONLY })
    ).toEqual([
      {
        kind: "collection",
        slug: "posts",
        field: "cards",
        cardinality: { copy: "many", target: "one" },
      },
      {
        kind: "collection",
        slug: "posts",
        field: "tags",
        cardinality: { copy: "one", target: "many" },
      },
    ]);
    expect(() =>
      assertSchemaFits({
        copy,
        target: posts(false, false),
        carried: POSTS_ONLY,
      })
    ).toThrow(
      /the field "cards" of the collection "posts", which holds one value here and many in the copy/
    );
    // The control: the same shapes on both sides fit.
    expect(
      schemaGaps({ copy, target: posts(true, false), carried: POSTS_ONLY })
    ).toEqual([]);
  });

  it("names a number that holds fractions copied into a whole-number one, and lets a whole number into one that holds them", () => {
    const price = (storage: Record<string, unknown> = {}) =>
      schema({
        collections: [
          entity("posts", [{ name: "price", type: "number", ...storage }]),
        ],
      });
    const decimal = { dbType: "decimal" };
    // A field made in the admin stores fractions as a float.
    const float = { options: { format: "float" } };
    for (const fractional of [decimal, float]) {
      expect(
        schemaGaps({
          copy: price(fractional),
          target: price(),
          carried: POSTS_ONLY,
        }),
        JSON.stringify(fractional)
      ).toEqual([
        {
          kind: "collection",
          slug: "posts",
          field: "price",
          types: { copy: "fractional number", target: "whole number" },
        },
      ]);
      expect(
        schemaGaps({
          copy: price(),
          target: price(fractional),
          carried: POSTS_ONLY,
        })
      ).toEqual([]);
    }
    expect(
      schemaGaps({
        copy: price(decimal),
        target: price(float),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
  });

  it("names a relation stored another way, or pointing at a collection the target's does not", () => {
    const author = (relationTo: string | string[]) =>
      schema({
        collections: [
          entity("posts", [
            { name: "author", type: "relationship", relationTo },
          ]),
        ],
      });
    // One collection's id against a reference naming one of several.
    expect(
      schemaGaps({
        copy: author(["authors"]),
        target: author("authors"),
        carried: POSTS_ONLY,
      })
    ).toEqual([
      {
        kind: "collection",
        slug: "posts",
        field: "author",
        types: {
          copy: "relation holding a reference to one of several collections",
          target: "relation holding one id",
        },
      },
    ]);
    expect(() =>
      assertSchemaFits({
        copy: author(["authors", "guests"]),
        target: author(["authors"]),
        carried: POSTS_ONLY,
      })
    ).toThrow(
      /the field "author" of the collection "posts", which doesn't point at the collection "guests" here/
    );
    expect(
      schemaGaps({
        copy: author("authors"),
        target: author("people"),
        carried: POSTS_ONLY,
      })
    ).toEqual([
      {
        kind: "collection",
        slug: "posts",
        field: "author",
        collections: ["authors"],
      },
    ]);
    // The control: a target pointing at the same collections, and more, fits.
    expect(
      schemaGaps({
        copy: author(["authors"]),
        target: author(["authors", "guests"]),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
  });

  it("reads a many-to-many as a list, at the top and in a field group, and a Schema Builder target as the walker reads it", () => {
    const manyToMany = {
      name: "tags",
      type: "relationship",
      options: { relationType: "manyToMany", target: "tags" },
    };
    const scalar = { name: "tags", type: "relationship", relationTo: "tags" };
    const posts = (field: unknown) =>
      schema({
        collections: [
          entity("posts", [
            field,
            { name: "card", type: "component", component: "card" },
          ]),
        ],
        fieldGroups: [entity("card", [field])],
      });
    expect(
      schemaGaps({
        copy: posts(manyToMany),
        target: posts(scalar),
        carried: POSTS_ONLY,
      })
    ).toEqual([
      {
        kind: "collection",
        slug: "posts",
        field: "tags",
        cardinality: { copy: "many", target: "one" },
      },
      {
        kind: "field group",
        slug: "card",
        field: "tags",
        cardinality: { copy: "many", target: "one" },
      },
    ]);
    // A Schema Builder relation names its collection in `options.target`.
    const builderTo = (target: string) => ({
      name: "tags",
      type: "relationship",
      options: { target },
    });
    expect(
      schemaGaps({
        copy: posts(builderTo("tags")),
        target: posts(builderTo("authors")),
        carried: POSTS_ONLY,
      }).map(gap => gap.collections)
    ).toEqual([["tags"], ["tags"]]);
    // An upload naming media points where one naming nothing does.
    const upload = (named: boolean) => ({
      name: "tags",
      type: "upload",
      ...(named ? { relationTo: "media" } : {}),
    });
    expect(
      schemaGaps({
        copy: posts(upload(true)),
        target: posts(upload(false)),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
  });

  it("reads a level's fields by the walk their storage uses, any container that only lays fields out included", () => {
    const row = (fields: unknown[]) =>
      schema({
        collections: [entity("posts", [{ type: "row", fields }])],
      });
    expect(
      schemaGaps({
        copy: row([TITLE, SUBTITLE]),
        target: row([TITLE]),
        carried: POSTS_ONLY,
      })
    ).toEqual([{ kind: "collection", slug: "posts", field: "subtitle" }]);
  });

  it("names a field the copy keeps in each language that the target keeps once, at the top and inside a group or repeater", () => {
    // Text is kept per language unless it says it isn't, inside a group or a
    // repeater as at the top; a container saying so shares all it holds.
    const fields = (shared: boolean) => [
      shared ? { ...TITLE, localized: false } : TITLE,
      {
        name: "hero",
        type: "group",
        fields: [
          shared
            ? { name: "caption", type: "text", localized: false }
            : { name: "caption", type: "text" },
        ],
      },
      {
        name: "slides",
        type: "repeater",
        ...(shared ? { localized: false } : {}),
        fields: [{ name: "label", type: "text" }],
      },
    ];
    const translated = (shared: boolean) =>
      schema({
        collections: [{ ...entity("posts", fields(shared)), localized: true }],
      });
    const languages = { copy: "each language", target: "one value" };
    expect(
      schemaGaps({
        copy: translated(false),
        target: translated(true),
        carried: POSTS_ONLY,
      })
    ).toEqual([
      { kind: "collection", slug: "posts", field: "title", languages },
      { kind: "collection", slug: "posts", field: "hero.caption", languages },
      { kind: "collection", slug: "posts", field: "slides.label", languages },
    ]);
    // The refusal says which way round.
    expect(() =>
      assertSchemaFits({
        copy: translated(false),
        target: translated(true),
        carried: POSTS_ONLY,
      })
    ).toThrow(
      'the field "title" of the collection "posts", which keeps one value for every language here and a value per language in the copy'
    );
    // The controls: a target keeping them per language too fits, and so does
    // one keeping per language what the copy keeps once, which loses nothing.
    expect(
      schemaGaps({
        copy: translated(false),
        target: translated(false),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
    expect(
      schemaGaps({
        copy: translated(true),
        target: translated(false),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
  });

  it("reads where an entity keeps its text as its storage does, whatever the entity says of translation", () => {
    const posts = (localized: boolean) =>
      schema({ collections: [{ ...entity("posts", [TITLE]), localized }] });
    // Every installation keeps translatable text per language, so a target
    // collection not marked translated still keeps each language's.
    expect(
      schemaGaps({
        copy: posts(true),
        target: posts(false),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
    // A database laid out as before that did keeps it once there.
    setPerLanguageStorage(false);
    try {
      expect(
        schemaGaps({
          copy: posts(true),
          target: posts(false),
          carried: POSTS_ONLY,
        })
      ).toEqual([
        {
          kind: "collection",
          slug: "posts",
          field: "title",
          languages: { copy: "each language", target: "one value" },
        },
      ]);
    } finally {
      _resetPerLanguageStorage();
    }
  });

  it("names a field the copy stores that the target declares virtual, and lets two virtual ones fit", () => {
    const PRICE = { name: "price", type: "number" };
    const posts = (price: Record<string, unknown>) =>
      schema({ collections: [entity("posts", [TITLE, price])] });
    const gap = {
      kind: "collection",
      slug: "posts",
      field: "price",
      virtual: true,
    };
    // A virtual field stores nothing, under either spelling of the flag, so
    // the target would drop every value the copy holds of it.
    for (const virtualPrice of [
      { ...PRICE, virtual: true },
      { ...PRICE, options: { virtual: true } },
    ]) {
      expect(
        schemaGaps({
          copy: posts(PRICE),
          target: posts(virtualPrice),
          carried: POSTS_ONLY,
        })
      ).toEqual([gap]);
    }
    expect(() =>
      assertSchemaFits({
        copy: posts(PRICE),
        target: posts({ ...PRICE, virtual: true }),
        carried: POSTS_ONLY,
      })
    ).toThrow(
      'the field "price" of the collection "posts", which stores nothing here and holds values in the copy'
    );
    // The controls: two virtual fields fit, as do two stored ones.
    expect(
      schemaGaps({
        copy: posts({ ...PRICE, virtual: true }),
        target: posts({ ...PRICE, virtual: true }),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
    expect(
      schemaGaps({
        copy: posts(PRICE),
        target: posts(PRICE),
        carried: POSTS_ONLY,
      })
    ).toEqual([]);
  });

  it("refuses an archive that carries content its own schema doesn't describe", () => {
    let refusal: unknown;
    try {
      schemaGaps({
        copy: schema({ collections: [entity("posts", [TITLE])] }),
        target: schema({}),
        carried: { collections: ["ghosts"], singles: [] },
      });
    } catch (error) {
      refusal = error;
    }
    expect(NextlyError.isCode(refusal, "INVALID_INPUT")).toBe(true);
    // The file's own names stay out of the message.
    expect((refusal as NextlyError).publicMessage).not.toContain("ghosts");
  });

  it("is refused before anything is written, naming each gap and saying to deploy the schema first", () => {
    const args = {
      copy: schema({ collections: [entity("posts", [TITLE, SUBTITLE])] }),
      target: schema({ collections: [entity("posts", [TITLE])] }),
      carried: POSTS_ONLY,
    };
    let refusal: unknown;
    try {
      assertSchemaFits(args);
    } catch (error) {
      refusal = error;
    }
    expect(NextlyError.isCode(refusal, "CONFLICT")).toBe(true);
    const message = (refusal as NextlyError).publicMessage;
    expect(message).toContain('the field "subtitle" of the collection "posts"');
    expect(message).toMatch(/deploy the schema first/i);
    expect(() =>
      assertSchemaFits({ ...args, target: args.copy })
    ).not.toThrow();
  });

  it("names ten gaps and counts the rest", () => {
    const fields = Array.from({ length: 12 }, (_, n) => ({
      name: `f${n}`,
      type: "text",
    }));
    let message = "";
    try {
      assertSchemaFits({
        copy: schema({ collections: [entity("posts", fields)] }),
        target: schema({ collections: [entity("posts", [])] }),
        carried: POSTS_ONLY,
      });
    } catch (error) {
      message = (error as NextlyError).publicMessage;
    }
    expect(message).toContain('"f9"');
    expect(message).not.toContain('"f10"');
    expect(message).toContain("and 2 more");
  });
});

describe("what an archive carries content for", () => {
  it("is each collection with entries or history and each Single saved or with history", () => {
    const part = { sha256: "0".repeat(64), bytes: 1 };
    const manifest = {
      parts: [
        { kind: "schema", path: "schema/schema.json", ...part },
        {
          kind: "content",
          collection: "posts",
          path: "content/posts/1.ndjson",
          lines: 1,
          ...part,
        },
        {
          kind: "content",
          collection: "posts",
          path: "content/posts/2.ndjson",
          lines: 1,
          ...part,
        },
        { kind: "single", single: "home", path: "singles/home.json", ...part },
        {
          kind: "versions",
          scope: "collection",
          of: "pages",
          path: "versions/collections/pages/1.ndjson",
          lines: 1,
          ...part,
        },
        {
          kind: "versions",
          scope: "single",
          of: "about",
          path: "versions/singles/about/1.ndjson",
          lines: 1,
          ...part,
        },
        { kind: "media-index", path: "media/index.ndjson", lines: 1, ...part },
      ],
    } as unknown as ArchiveManifest;
    expect(carriedEntities(manifest)).toEqual({
      collections: ["pages", "posts"],
      singles: ["about", "home"],
    });
  });
});
