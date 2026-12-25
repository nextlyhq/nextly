/**
 * The walker over stored content: every reference shape it lists, and the
 * same walk rewriting each of them by a map.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import { ALL_FIELD_TYPES } from "../../../../collections/fields/types";
import { currentFieldGroupTypeKey } from "../../../field-groups/storage/field-group-type-key";
import { UNPLACED } from "../../../i18n/shared-structure";
import type { FieldGroupSchemas } from "../../../media/usage/media-references";
import {
  listContentReferences,
  rewriteContentReferences,
} from "../content-references";
import { FIELD_REFERENCE_KINDS } from "../field-reference-kinds";
import type {
  PluginReferenceShapes,
  PreparedReferenceShape,
} from "../plugin-reference-shapes";
import type { ReferenceMap } from "../reference-map";

const A = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0a01";
const B = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0a02";
const C = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0a03";
const NEW_A = "9a9a9a9a-0000-4000-8000-00000000000a";
const NEW_B = "9a9a9a9a-0000-4000-8000-00000000000b";
const NEW_C = "9a9a9a9a-0000-4000-8000-00000000000c";
const NODE_ID = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0aff";

const f = (field: Record<string, unknown>): FieldConfig =>
  field as unknown as FieldConfig;

/** A map moving A, B and C in every collection named. */
function mapOf(
  collections: string[],
  addresses: Record<string, string> = {}
): ReferenceMap {
  const ids = new Map([
    [A, NEW_A],
    [B, NEW_B],
    [C, NEW_C],
  ]);
  return {
    ids: new Map(collections.map(slug => [slug, ids])),
    addresses: new Map(Object.entries(addresses)),
  };
}

describe("FIELD_REFERENCE_KINDS", () => {
  // The walker dispatches from this table, so a core field type missing from
  // it is one the walker would read as nothing.
  it("says how every core field type holds references", () => {
    expect(Object.keys(FIELD_REFERENCE_KINDS).sort()).toEqual(
      [...ALL_FIELD_TYPES].sort()
    );
  });
});

describe("relationships", () => {
  const fields = [
    f({ type: "relationship", name: "author", relationTo: "people" }),
    f({
      type: "relationship",
      name: "tags",
      relationTo: "tags",
      hasMany: true,
    }),
    // As SQLite and MySQL return a JSON column.
    f({
      type: "relationship",
      name: "text",
      relationTo: "tags",
      hasMany: true,
    }),
    f({ type: "relationship", name: "either", relationTo: ["people", "tags"] }),
    f({
      type: "relationship",
      name: "many",
      relationTo: ["people", "tags"],
      hasMany: true,
    }),
    f({ type: "relationship", name: "expanded", relationTo: "people" }),
    // The Schema Builder spells the target `options.target`.
    f({ type: "relationship", name: "built", options: { target: "people" } }),
    f({ type: "relationship", name: "numbered", relationTo: "people" }),
  ];
  const values = {
    author: A,
    tags: [A, B],
    text: JSON.stringify([C]),
    either: { relationTo: "tags", value: B },
    many: [
      { relationTo: "people", value: A },
      { relationTo: "tags", value: { id: C } },
    ],
    expanded: { id: B, title: "Bea" },
    built: C,
    numbered: 7,
  };

  it("lists an id in every shape, with the collection it is in", () => {
    expect(listContentReferences(fields, values)).toEqual([
      { kind: "link", fieldPath: "author", collection: "people", id: A },
      { kind: "link", fieldPath: "tags", collection: "tags", id: A },
      { kind: "link", fieldPath: "tags", collection: "tags", id: B },
      { kind: "link", fieldPath: "text", collection: "tags", id: C },
      { kind: "link", fieldPath: "either", collection: "tags", id: B },
      { kind: "link", fieldPath: "many", collection: "people", id: A },
      { kind: "link", fieldPath: "many", collection: "tags", id: C },
      { kind: "link", fieldPath: "expanded", collection: "people", id: B },
      { kind: "link", fieldPath: "built", collection: "people", id: C },
      { kind: "link", fieldPath: "numbered", collection: "people", id: "7" },
    ]);
  });

  it("rewrites each id by its own collection's map, in its stored form", () => {
    const map: ReferenceMap = {
      ids: new Map([
        [
          "people",
          new Map([
            [A, NEW_A],
            [B, NEW_B],
            [C, NEW_C],
            ["7", "8"],
          ]),
        ],
        [
          "tags",
          new Map([
            [A, "tag-a"],
            [B, "tag-b"],
            [C, "tag-c"],
          ]),
        ],
      ]),
    };
    expect(rewriteContentReferences(fields, values, map)).toEqual({
      author: NEW_A,
      tags: ["tag-a", "tag-b"],
      text: JSON.stringify(["tag-c"]),
      either: { relationTo: "tags", value: "tag-b" },
      many: [
        { relationTo: "people", value: NEW_A },
        { relationTo: "tags", value: { id: "tag-c" } },
      ],
      expanded: { id: NEW_B, title: "Bea" },
      built: NEW_C,
      // A number stays a number.
      numbered: 8,
    });
  });

  // A Schema Builder many-to-many names its target in `options.target`, which
  // wins over a stale `relationTo` beside it, as everywhere the field is read.
  it("reads a many-to-many's id in the collection its options name", () => {
    const tagged = [
      f({
        type: "relationship",
        name: "tags",
        relationTo: "old-tags",
        options: { relationType: "manyToMany", target: "tags" },
      }),
    ];
    expect(listContentReferences(tagged, { tags: [A] })).toEqual([
      { kind: "link", fieldPath: "tags", collection: "tags", id: A },
    ]);
  });

  // An id in a field that may point at several collections, held without
  // naming one, cannot be placed in any of them.
  it("keeps an id whose collection the value and field do not name", () => {
    const either = [
      f({ type: "relationship", name: "either", relationTo: ["a", "b"] }),
    ];
    expect(listContentReferences(either, { either: A })).toEqual([
      { kind: "link", fieldPath: "either", collection: null, id: A },
    ]);
    const values = { either: A };
    expect(rewriteContentReferences(either, values, mapOf(["a", "b"]))).toBe(
      values
    );
  });
});

describe("uploads", () => {
  it("lists an upload naming no collection as a media item's", () => {
    const fields = [
      f({ type: "upload", name: "image" }),
      f({ type: "upload", name: "file", relationTo: "documents" }),
      f({ type: "upload", name: "gallery", hasMany: true }),
    ];
    const values = { image: A, file: B, gallery: JSON.stringify([A, C]) };
    expect(listContentReferences(fields, values)).toEqual([
      { kind: "link", fieldPath: "image", collection: "media", id: A },
      { kind: "link", fieldPath: "file", collection: "documents", id: B },
      { kind: "link", fieldPath: "gallery", collection: "media", id: A },
      { kind: "link", fieldPath: "gallery", collection: "media", id: C },
    ]);
    expect(rewriteContentReferences(fields, values, mapOf(["media"]))).toEqual({
      image: NEW_A,
      file: B,
      gallery: JSON.stringify([NEW_A, NEW_C]),
    });
  });
});

describe("rich text", () => {
  const fields = [f({ type: "richText", name: "body" })];
  const body = {
    root: {
      type: "root",
      children: [
        { type: "image", src: "/uploads/a.png", altText: "A" },
        {
          type: "gallery",
          images: [
            { src: `/api/media/${B}/raw?w=200` },
            { src: "https://elsewhere.example/c.png" },
            // The same route on another host names that site's item.
            { src: `https://source.example/api/media/${A}/raw` },
          ],
        },
        // A link names a page, not a file...
        { type: "link", url: "https://example.com/about", children: [] },
        // ...unless it names a media item by its route.
        { type: "link", url: `/api/media/${C}/raw`, children: [] },
      ],
    },
  };

  it("lists every src, naming the media item a route address names", () => {
    expect(listContentReferences(fields, { body })).toEqual([
      { kind: "address", fieldPath: "body", url: "/uploads/a.png" },
      {
        kind: "address",
        fieldPath: "body",
        url: `/api/media/${B}/raw?w=200`,
        mediaId: B,
      },
      {
        kind: "address",
        fieldPath: "body",
        url: "https://elsewhere.example/c.png",
      },
      {
        kind: "address",
        fieldPath: "body",
        url: `https://source.example/api/media/${A}/raw`,
      },
      {
        kind: "address",
        fieldPath: "body",
        url: `/api/media/${C}/raw`,
        mediaId: C,
      },
    ]);
  });

  it("rewrites mapped addresses and the route of a moved media item", () => {
    const stored = JSON.stringify(body);
    const next = rewriteContentReferences(
      fields,
      { body: stored },
      mapOf(["media"], { "/uploads/a.png": "https://cdn.example/a.png" })
    );
    // A rich-text column a dialect returned as a string stays one.
    expect(typeof next.body).toBe("string");
    const rewritten = JSON.parse(String(next.body)) as typeof body;
    expect(rewritten.root.children[0]).toMatchObject({
      src: "https://cdn.example/a.png",
    });
    expect(rewritten.root.children[1]).toEqual({
      type: "gallery",
      images: [
        { src: `/api/media/${NEW_B}/raw?w=200` },
        { src: "https://elsewhere.example/c.png" },
        { src: `https://source.example/api/media/${A}/raw` },
      ],
    });
    expect(rewritten.root.children[2]).toEqual(body.root.children[2]);
    expect(rewritten.root.children[3]).toMatchObject({
      url: `/api/media/${NEW_C}/raw`,
    });
  });
});

describe("JSON and block documents", () => {
  const fields = [
    f({ type: "json", name: "listed" }),
    f({ type: "json", name: "unlisted" }),
    f({ type: "json", name: "plain" }),
  ];
  const values = {
    listed: {
      formatVersion: 1,
      assets: { mediaIds: [A] },
      nodes: [
        {
          id: NODE_ID,
          type: "image",
          // A node holds the media the list names by id, in its props and
          // its bindings' fallbacks; an id the list does not name is not one.
          props: { src: "/uploads/b.png", image: A, other: B },
          bindings: { image: { fallback: A } },
        },
      ],
    },
    unlisted: {
      formatVersion: 1,
      nodes: [{ id: NODE_ID, type: "image", props: { mediaId: C } }],
    },
    plain: { font: { url: "/uploads/font.woff2" }, ids: [A] },
  };

  it("lists a block document's media list and node addresses, and other JSON's addresses", () => {
    expect(listContentReferences(fields, values)).toEqual([
      { kind: "link", fieldPath: "listed", collection: "media", id: A },
      { kind: "address", fieldPath: "listed", url: "/uploads/b.png" },
      { kind: "link", fieldPath: "listed", collection: "media", id: A },
      { kind: "link", fieldPath: "listed", collection: "media", id: A },
      // A node's own id is never taken for a media item's.
      {
        kind: "link",
        fieldPath: "unlisted",
        collection: "media",
        id: C,
        inferred: true,
      },
      { kind: "address", fieldPath: "plain", url: "/uploads/font.woff2" },
    ]);
  });

  it("rewrites them, leaving a plain JSON value's own ids alone", () => {
    const next = rewriteContentReferences(
      fields,
      values,
      mapOf(["media"], { "/uploads/b.png": "/files/b.png" })
    );
    expect(next).toEqual({
      listed: {
        formatVersion: 1,
        assets: { mediaIds: [NEW_A] },
        nodes: [
          {
            id: NODE_ID,
            type: "image",
            props: { src: "/files/b.png", image: NEW_A, other: B },
            bindings: { image: { fallback: NEW_A } },
          },
        ],
      },
      unlisted: {
        formatVersion: 1,
        nodes: [{ id: NODE_ID, type: "image", props: { mediaId: NEW_C } }],
      },
      plain: values.plain,
    });
  });
});

describe("groups and repeaters", () => {
  const fields = [
    f({
      type: "group",
      name: "hero",
      fields: [f({ type: "upload", name: "image" })],
    }),
    f({
      type: "repeater",
      name: "links",
      fields: [f({ type: "relationship", name: "page", relationTo: "pages" })],
    }),
    // A nameless group keeps its fields on the row that holds it.
    f({
      type: "group",
      fields: [
        f({ type: "relationship", name: "owner", relationTo: "people" }),
      ],
    }),
  ];
  const values = {
    hero: JSON.stringify({ image: A }),
    links: [
      { id: "row-1", page: B },
      { id: "row-2", page: C },
    ],
    owner: A,
  };

  it("lists the references inside them, by the path of field names", () => {
    expect(listContentReferences(fields, values)).toEqual([
      { kind: "link", fieldPath: "hero.image", collection: "media", id: A },
      { kind: "link", fieldPath: "links.page", collection: "pages", id: B },
      { kind: "link", fieldPath: "links.page", collection: "pages", id: C },
      { kind: "link", fieldPath: "owner", collection: "people", id: A },
    ]);
  });

  it("rewrites them, keeping each row's own id", () => {
    expect(
      rewriteContentReferences(
        fields,
        values,
        mapOf(["media", "pages", "people"])
      )
    ).toEqual({
      hero: JSON.stringify({ image: NEW_A }),
      links: [
        { id: "row-1", page: NEW_B },
        { id: "row-2", page: NEW_C },
      ],
      owner: NEW_A,
    });
  });
});

describe("field groups", () => {
  const schemas: FieldGroupSchemas = new Map([
    [
      "card",
      {
        fields: [
          f({ type: "upload", name: "image" }),
          f({ type: "fieldGroup", name: "cta", fieldGroup: "cta" }),
        ],
      },
    ],
    [
      "cta",
      {
        fields: [
          f({ type: "relationship", name: "page", relationTo: "pages" }),
        ],
      },
    ],
  ]);
  const fields = [
    f({ type: "component", name: "card", component: "card" }),
    f({ type: "fieldGroup", name: "zone", fieldGroups: ["card", "cta"] }),
  ];
  const values = {
    card: { image: A, cta: { page: B } },
    zone: [
      { [currentFieldGroupTypeKey]: "cta", page: C },
      // Written under the spelling before the storage migration.
      { _componentType: "card", image: B },
    ],
  };

  it("lists each instance's references by the schema it names, nested ones included", () => {
    expect(
      listContentReferences(fields, values, { fieldGroupSchemas: schemas })
    ).toEqual([
      { kind: "link", fieldPath: "card.image", collection: "media", id: A },
      { kind: "link", fieldPath: "card.cta.page", collection: "pages", id: B },
      { kind: "link", fieldPath: "zone.page", collection: "pages", id: C },
      { kind: "link", fieldPath: "zone.image", collection: "media", id: B },
    ]);
  });

  it("rewrites them", () => {
    expect(
      rewriteContentReferences(fields, values, mapOf(["media", "pages"]), {
        fieldGroupSchemas: schemas,
      })
    ).toEqual({
      card: { image: NEW_A, cta: { page: NEW_B } },
      zone: [
        { [currentFieldGroupTypeKey]: "cta", page: NEW_C },
        { _componentType: "card", image: NEW_B },
      ],
    });
  });

  // A version snapshot's fields arrive enriched with their schemas.
  it("reads a field enriched with its own schema when no map is given", () => {
    const enriched = [
      f({
        type: "component",
        name: "card",
        component: "card",
        componentFields: [f({ type: "upload", name: "image" })],
      }),
    ];
    expect(listContentReferences(enriched, { card: { image: A } })).toEqual([
      { kind: "link", fieldPath: "card.image", collection: "media", id: A },
    ]);
  });
});

describe("plugin field types", () => {
  const shapes: PluginReferenceShapes = new Map([
    [
      "productPicker",
      {
        visit: (value, at) => {
          if (typeof value !== "object" || value === null) return value;
          const { sku } = value as { sku?: unknown };
          if (typeof sku !== "string") return value;
          const next = at({ collection: "products", id: sku });
          return next === undefined ? value : { ...value, sku: next };
        },
      },
    ],
  ]);
  const fields = [
    f({ type: "productPicker", name: "product" }),
    f({ type: "mapPin", name: "pin" }),
  ];
  const values = {
    product: { sku: A },
    pin: { marker: { url: "/uploads/pin.svg" }, lat: 1 },
  };

  it("lists a declared type's references, and an undeclared type's addresses", () => {
    expect(
      listContentReferences(fields, values, { pluginShapes: shapes })
    ).toEqual([
      { kind: "link", fieldPath: "product", collection: "products", id: A },
      { kind: "address", fieldPath: "pin", url: "/uploads/pin.svg" },
    ]);
  });

  it("rewrites through the declared shape", () => {
    expect(
      rewriteContentReferences(
        fields,
        values,
        mapOf(["products"], { "/uploads/pin.svg": "/files/pin.svg" }),
        { pluginShapes: shapes }
      )
    ).toEqual({
      product: { sku: NEW_A },
      pin: { marker: { url: "/files/pin.svg" }, lat: 1 },
    });
  });
});

describe("a plugin field type holding a block document", () => {
  // The plugin's shape names what only the plugin can tell: the component a
  // placement places. Everything else in the document is core's to read.
  const placed: PluginReferenceShapes = new Map([
    [
      "blocks",
      {
        visit: (value, at) => {
          const document = value as {
            nodes: Array<{ props: Record<string, unknown> }>;
          };
          let moved = false;
          const nodes = document.nodes.map(node => {
            const id = node.props.componentId;
            if (typeof id !== "string") return node;
            const next = at({ collection: "components", id });
            if (next === undefined) return node;
            moved = true;
            return { ...node, props: { ...node.props, componentId: next } };
          });
          return moved ? { ...document, nodes } : value;
        },
      },
    ],
  ]);
  const fields = [f({ type: "blocks", name: "content" })];
  const content = {
    formatVersion: 1,
    assets: { mediaIds: [A] },
    nodes: [
      {
        id: NODE_ID,
        type: "image",
        props: { src: "/uploads/b.png", image: A },
        bindings: { image: { $bind: "cover", fallback: "/uploads/fall.jpg" } },
      },
      {
        id: "n2",
        type: "button",
        props: { entryCollection: "posts", entryId: C },
      },
      { id: "n3", type: "component-instance", props: { componentId: B } },
    ],
    settings: {
      seo: { image: { $bind: "cover", fallback: "/uploads/share.png" } },
      styles: { base: { base: { background: { url: "/uploads/bg.jpg" } } } },
    },
  };

  it("lists what core reads in a block document, then the shape's own, each once", () => {
    expect(
      listContentReferences(fields, { content }, { pluginShapes: placed })
    ).toEqual([
      { kind: "link", fieldPath: "content", collection: "media", id: A },
      { kind: "address", fieldPath: "content", url: "/uploads/b.png" },
      { kind: "link", fieldPath: "content", collection: "media", id: A },
      { kind: "address", fieldPath: "content", url: "/uploads/fall.jpg" },
      { kind: "link", fieldPath: "content", collection: "posts", id: C },
      { kind: "address", fieldPath: "content", url: "/uploads/bg.jpg" },
      { kind: "address", fieldPath: "content", url: "/uploads/share.png" },
      { kind: "link", fieldPath: "content", collection: "components", id: B },
    ]);
  });

  it("rewrites both: an image's address and media, a button's entry, the fallbacks and styles, and the component", () => {
    const next = rewriteContentReferences(
      fields,
      { content },
      mapOf(["media", "posts", "components"], {
        "/uploads/b.png": "/files/b.png",
        "/uploads/fall.jpg": "/files/fall.jpg",
        "/uploads/share.png": "/files/share.png",
        "/uploads/bg.jpg": "/files/bg.jpg",
      }),
      { pluginShapes: placed }
    );
    expect(next.content).toEqual({
      formatVersion: 1,
      assets: { mediaIds: [NEW_A] },
      nodes: [
        {
          id: NODE_ID,
          type: "image",
          props: { src: "/files/b.png", image: NEW_A },
          bindings: {
            image: { $bind: "cover", fallback: "/files/fall.jpg" },
          },
        },
        {
          id: "n2",
          type: "button",
          props: { entryCollection: "posts", entryId: NEW_C },
        },
        {
          id: "n3",
          type: "component-instance",
          props: { componentId: NEW_B },
        },
      ],
      settings: {
        seo: { image: { $bind: "cover", fallback: "/files/share.png" } },
        styles: { base: { base: { background: { url: "/files/bg.jpg" } } } },
      },
    });
  });

  it("leaves a value that is no block document to the shape alone", () => {
    // An address-looking string under `url` is the plugin's to call one.
    const value = { nodes: [{ props: { url: "/uploads/x.png" } }] };
    expect(
      listContentReferences(
        fields,
        { content: value },
        { pluginShapes: placed }
      )
    ).toEqual([]);
  });
});

describe("a document's own field declared to hold ids", () => {
  const formId: PreparedReferenceShape = {
    visit: (value, at) =>
      typeof value === "string"
        ? (at({ collection: "forms", id: value }) ?? value)
        : value,
  };
  // The same name inside a group is another field, and stays plain text.
  const fields = [
    f({ type: "text", name: "form" }),
    f({
      type: "group",
      name: "meta",
      fields: [f({ type: "text", name: "form" })],
    }),
  ];
  const values = { form: A, meta: { form: A } };
  const context = { fieldShapes: new Map([["form", formId]]) };

  it("lists the id a top-level text field holds, and nothing in a nested one of the same name", () => {
    expect(listContentReferences(fields, values, context)).toEqual([
      { kind: "link", fieldPath: "form", collection: "forms", id: A },
    ]);
    // Without the declaration the text field holds nothing.
    expect(listContentReferences(fields, values)).toEqual([]);
  });

  it("rewrites that id by the map", () => {
    expect(
      rewriteContentReferences(fields, values, mapOf(["forms"]), context)
    ).toEqual({ form: NEW_A, meta: { form: A } });
  });
});

describe("what is not a reference", () => {
  it("reads nothing in a plain field, however id-like its value", () => {
    const fields = [
      f({ type: "text", name: "code" }),
      f({ type: "select", name: "choice", hasMany: true }),
      f({ type: "chips", name: "chips" }),
    ];
    expect(
      listContentReferences(fields, { code: A, choice: [B], chips: [C] })
    ).toEqual([]);
  });

  it("returns the very value it was given when the map moves nothing in it", () => {
    const fields = [
      f({ type: "relationship", name: "author", relationTo: "people" }),
      f({ type: "richText", name: "body" }),
    ];
    const values = {
      author: A,
      body: { root: { children: [{ src: "/uploads/a.png" }] } },
    };
    expect(rewriteContentReferences(fields, values, mapOf(["tags"]))).toBe(
      values
    );
  });
});

describe("review cases", () => {
  it("keeps a mapped id a string when a number could not hold it exactly", () => {
    const fields = [
      f({ type: "relationship", name: "item", relationTo: "items" }),
    ];
    const map: ReferenceMap = {
      ids: new Map([
        [
          "items",
          new Map([
            ["7", "9007199254740993"],
            ["8", "9"],
            ["10", "011"],
          ]),
        ],
      ]),
    };
    expect(rewriteContentReferences(fields, { item: 7 }, map)).toEqual({
      item: "9007199254740993",
    });
    // An ordinary mapping between whole numbers stays a number.
    expect(rewriteContentReferences(fields, { item: 8 }, map)).toEqual({
      item: 9,
    });
    // A leading zero is part of the id, which a number would drop.
    expect(rewriteContentReferences(fields, { item: 10 }, map)).toEqual({
      item: "011",
    });
  });

  it("rewrites an expanded record's id, not an ordinary field named value", () => {
    const fields = [
      f({ type: "relationship", name: "author", relationTo: "people" }),
    ];
    const next = rewriteContentReferences(
      fields,
      { author: { id: A, value: B, name: "Sara" } },
      mapOf(["people"])
    );
    expect(next.author).toEqual({ id: NEW_A, value: B, name: "Sara" });
    // A polymorphic wrapper still has its value rewritten.
    const poly = rewriteContentReferences(
      [f({ type: "relationship", name: "x", relationTo: ["people", "posts"] })],
      { x: { relationTo: "people", value: A } },
      mapOf(["people"])
    );
    expect(poly.x).toEqual({ relationTo: "people", value: NEW_A });
  });

  it("rewrites a rich-text link the map moves by its exact address", () => {
    const fields = [f({ type: "richText", name: "body" })];
    const body = {
      root: {
        children: [
          { type: "link", url: "/uploads/manual.pdf", children: [] },
          { type: "link", url: "https://example.com/about", children: [] },
        ],
      },
    };
    const next = rewriteContentReferences(
      fields,
      { body },
      mapOf([], { "/uploads/manual.pdf": "https://cdn.example/manual.pdf" })
    );
    expect(next.body).toEqual({
      root: {
        children: [
          { type: "link", url: "https://cdn.example/manual.pdf", children: [] },
          { type: "link", url: "https://example.com/about", children: [] },
        ],
      },
    });
    // A listing still names only what the content itself shows to be a file.
    expect(listContentReferences(fields, { body })).toEqual([]);
  });

  it("keeps a media route the address map keeps as it is, though its item moves", () => {
    const fields = [f({ type: "richText", name: "body" })];
    const url = `/api/media/${A}/raw`;
    const body = { root: { children: [{ type: "image", src: url }] } };
    const next = rewriteContentReferences(
      fields,
      { body },
      mapOf(["media"], { [url]: url })
    );
    expect(next.body).toBe(body);
  });
});

describe("review cases, round two", () => {
  it("rewrites a repeater's translation overlay, keyed by row id", () => {
    const fields = [
      f({
        type: "repeater",
        name: "slides",
        fields: [f({ type: "richText", name: "caption" })],
      }),
    ];
    const overlay = {
      row1: {
        caption: {
          root: { children: [{ type: "image", src: "/uploads/a.png" }] },
        },
      },
    };
    const next = rewriteContentReferences(
      fields,
      { slides: overlay },
      mapOf([], { "/uploads/a.png": "https://cdn.example/a.png" }),
      { translationOverlay: true }
    );
    expect(next.slides).toEqual({
      row1: {
        caption: {
          root: {
            children: [{ type: "image", src: "https://cdn.example/a.png" }],
          },
        },
      },
    });
  });

  it("lists and rewrites the media ids a json field declares", () => {
    const fields = [f({ type: "json", name: "fields" })];
    const value = [
      {
        name: "colour",
        options: [{ label: "Red", image: A }, { label: "Blue" }],
      },
    ];
    const declared = (name: string) =>
      name === "fields"
        ? (v: unknown) =>
            (v as typeof value).flatMap(field =>
              field.options.flatMap(o =>
                o.image ? [{ path: "options.image", mediaId: o.image }] : []
              )
            )
        : undefined;
    expect(
      listContentReferences(
        fields,
        { fields: value },
        {
          declaredJsonReferences: declared,
        }
      )
    ).toEqual([
      { kind: "link", fieldPath: "fields", collection: "media", id: A },
    ]);
    const next = rewriteContentReferences(
      fields,
      { fields: value },
      mapOf(["media"]),
      { declaredJsonReferences: declared }
    );
    expect(next.fields).toEqual([
      {
        name: "colour",
        options: [{ label: "Red", image: NEW_A }, { label: "Blue" }],
      },
    ]);
  });

  it("rewrites a block document's social image fallback address", () => {
    const fields = [f({ type: "json", name: "layout" })];
    const layout = {
      formatVersion: 1,
      nodes: [],
      assets: { mediaIds: [] },
      settings: {
        seo: {
          image: { $bind: "cover", fallback: "/uploads/share.png" },
        },
      },
    };
    const next = rewriteContentReferences(
      fields,
      { layout },
      mapOf([], { "/uploads/share.png": "https://cdn.example/share.png" })
    );
    expect((next.layout as typeof layout).settings.seo.image.fallback).toBe(
      "https://cdn.example/share.png"
    );
  });
});

describe("review cases, round three", () => {
  it("reads a single-target field's record as the item, whatever keys it has", () => {
    const fields = [
      f({ type: "relationship", name: "owner", relationTo: "people" }),
    ];
    const next = rewriteContentReferences(
      fields,
      { owner: { id: A, relationTo: "tags", value: B } },
      mapOf(["people", "tags"])
    );
    expect(next.owner).toEqual({ id: NEW_A, relationTo: "tags", value: B });
  });

  it("reads an address in a list under a block node's url key", () => {
    const fields = [f({ type: "json", name: "layout" })];
    const layout = {
      formatVersion: 1,
      assets: { mediaIds: [] },
      nodes: [
        { id: "n1", type: "gallery", props: { url: ["/uploads/a.svg"] } },
      ],
    };
    expect(listContentReferences(fields, { layout })).toEqual([
      { kind: "address", fieldPath: "layout", url: "/uploads/a.svg" },
    ]);
  });

  it("reads the page's own style addresses in a block document", () => {
    const fields = [f({ type: "json", name: "layout" })];
    const layout = {
      formatVersion: 1,
      nodes: [],
      settings: {
        styles: { base: { base: { background: { url: "/uploads/bg.jpg" } } } },
      },
    };
    const next = rewriteContentReferences(
      fields,
      { layout },
      mapOf([], { "/uploads/bg.jpg": "https://cdn.example/bg.jpg" })
    );
    expect(
      (next.layout as typeof layout).settings.styles.base.base.background.url
    ).toBe("https://cdn.example/bg.jpg");
  });

  it("rewrites a declared media id only at the path the field declares", () => {
    const fields = [f({ type: "json", name: "fields" })];
    const value = [{ name: "c", options: [{ image: A, value: A }] }];
    const declared = (name: string) =>
      name === "fields"
        ? () => [{ path: "options.image", mediaId: A }]
        : undefined;
    const next = rewriteContentReferences(
      fields,
      { fields: value },
      mapOf(["media"]),
      { declaredJsonReferences: declared }
    );
    expect(next.fields).toEqual([
      { name: "c", options: [{ image: NEW_A, value: A }] },
    ]);
  });
});

describe("review cases, round four", () => {
  it("lists and rewrites an address a block node's image binding falls back to", () => {
    const fields = [f({ type: "json", name: "layout" })];
    const layout = {
      formatVersion: 1,
      assets: { mediaIds: [] },
      nodes: [
        {
          id: "n1",
          type: "image",
          props: {},
          bindings: {
            mediaId: { $bind: "cover", fallback: "/uploads/fallback.jpg" },
          },
        },
      ],
    };
    expect(listContentReferences(fields, { layout })).toEqual([
      { kind: "address", fieldPath: "layout", url: "/uploads/fallback.jpg" },
    ]);
    const next = rewriteContentReferences(
      fields,
      { layout },
      mapOf([], { "/uploads/fallback.jpg": "https://cdn.example/f.jpg" })
    );
    expect(
      (next.layout as typeof layout).nodes[0]?.bindings.mediaId.fallback
    ).toBe("https://cdn.example/f.jpg");
  });
});

describe("review cases, round five", () => {
  const fields = [f({ type: "json", name: "layout" })];
  const node = {
    id: "n1",
    type: "button",
    props: { entryCollection: "posts", entryId: A },
  };

  it("lists a block node's link to an entry in the collection it names", () => {
    expect(
      listContentReferences(fields, {
        layout: { formatVersion: 1, assets: { mediaIds: [] }, nodes: [node] },
      })
    ).toEqual([
      { kind: "link", fieldPath: "layout", collection: "posts", id: A },
    ]);
    // With no media list, the entry's id is still the entry's, not a media item's.
    expect(
      listContentReferences(fields, {
        layout: { formatVersion: 1, nodes: [node] },
      })
    ).toEqual([
      { kind: "link", fieldPath: "layout", collection: "posts", id: A },
    ]);
  });

  it("rewrites a block node's link to an entry by its collection's map", () => {
    const next = rewriteContentReferences(
      fields,
      { layout: { formatVersion: 1, assets: { mediaIds: [] }, nodes: [node] } },
      mapOf(["posts"])
    );
    expect(
      (next.layout as { nodes: (typeof node)[] }).nodes[0]?.props.entryId
    ).toBe(NEW_A);
  });
});

describe("review cases, round six", () => {
  // A repeatable field group splits as a repeater does, so a translation
  // overlay keeps its instances keyed by instance id, at any depth.
  it("reads a repeatable field group's translation overlay by instance id, nested in a repeater's", () => {
    const schemas: FieldGroupSchemas = new Map([
      ["card", { fields: [f({ type: "richText", name: "body" })] }],
    ]);
    const fields = [
      f({
        type: "repeater",
        name: "slides",
        fields: [
          f({
            type: "fieldGroup",
            name: "cards",
            fieldGroup: "card",
            repeatable: true,
          }),
        ],
      }),
    ];
    const overlay = {
      row1: {
        cards: {
          card1: {
            body: {
              root: { children: [{ type: "image", src: "/uploads/a.png" }] },
            },
          },
        },
      },
    };
    const next = rewriteContentReferences(
      fields,
      { slides: overlay },
      mapOf([], { "/uploads/a.png": "https://cdn.example/a.png" }),
      { translationOverlay: true, fieldGroupSchemas: schemas }
    );
    expect(next.slides).toEqual({
      row1: {
        cards: {
          card1: {
            body: {
              root: {
                children: [{ type: "image", src: "https://cdn.example/a.png" }],
              },
            },
          },
        },
      },
    });
  });
});

describe("text laid on nothing", () => {
  const link = (name: string, relationTo: string) =>
    f({ type: "relationship", name, relationTo });
  const box = (...fields: FieldConfig[]) =>
    f({ type: "group", name: "box", fields });
  const body = f({ type: "richText", name: "body" });
  const lead = f({ type: "component", name: "lead", components: ["group-0"] });
  // The map moves what a value becomes on again, so a second move would show.
  const onward = new Map([
    [A, NEW_A],
    [NEW_A, NEW_C],
  ]);
  const moves = {
    ids: new Map([
      ["pages", onward],
      ["people", new Map([[A, NEW_B]])],
      ["teams", onward],
      ["files", new Map([[B, NEW_B]])],
    ]),
    addresses: new Map([
      ["/uploads/a.png", "/uploads/b.png"],
      ["/uploads/b.png", "/uploads/c.png"],
    ]),
  };
  /** As a value under a name no field has is read: each string moved, wherever it is. */
  const unnamedKeys = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value), (_key, each: unknown) =>
      typeof each === "string"
        ? (moves.addresses.get(each) ?? onward.get(each) ?? each)
        : each
    );
  /** `kept` once moved, read by a field group for each of `groups`, in turn. */
  const moved = (groups: FieldConfig[][], kept: Record<string, unknown>) => {
    const fieldGroupSchemas: FieldGroupSchemas = new Map(
      groups.map((fields, index) => [`group-${index}`, { fields }])
    );
    const next = rewriteContentReferences(
      [lead],
      { lead: { [C]: { [UNPLACED]: kept } } },
      moves,
      { translationOverlay: true, fieldGroupSchemas, unnamedKeys }
    ) as { lead: Record<string, Record<string, unknown>> };
    return next.lead[C][UNPLACED];
  };

  it.each<[string, FieldConfig[], string]>([
    [
      "stays where two targets move it differently",
      [link("at", "pages"), link("at", "people")],
      A,
    ],
    [
      "moves where two targets move it alike",
      [link("at", "pages"), link("at", "teams")],
      NEW_A,
    ],
    [
      "moves where one target alone moves it",
      [link("at", "files"), link("at", "pages")],
      NEW_A,
    ],
    [
      "moves by the target alone where the other has a plain text there",
      [link("at", "pages"), f({ type: "text", name: "at" })],
      NEW_A,
    ],
    [
      "stays where no target moves it",
      [link("at", "files"), link("at", "files")],
      A,
    ],
  ])("%s, whichever field group is read first", (_what, fields, at) => {
    for (const order of [fields, [...fields].reverse()]) {
      const groups = order.map(field => [field]);
      expect(moved(groups, { at: A })).toEqual({ at });
      // Beside it, in a list or in a container's JSON text, each part is judged by itself.
      const inside = order.map(field => [box(field, link("own", "files"))]);
      expect(moved(inside, { box: JSON.stringify({ at: A, own: B }) })).toEqual(
        {
          box: JSON.stringify({ at, own: NEW_B }),
        }
      );
    }
  });

  it("moves an address once, its query kept, whatever a target beside it does", () => {
    const text = (src: string) => ({ root: { children: [{ src }] } });
    const groups = ["pages", "people"].map(to => [box(link("at", to), body)]);
    for (const query of ["", "?v=1", "#page=2"]) {
      expect(
        moved(groups, { box: { at: A, body: text(`/uploads/a.png${query}`) } })
      ).toEqual({ box: { at: A, body: text(`/uploads/b.png${query}`) } });
    }
  });

  it("moves once under a name no field group has a field for", () => {
    const groups = [[link("at", "pages")], [body]];
    expect(moved(groups, { gone: "/uploads/a.png", at: A })).toEqual({
      gone: "/uploads/b.png",
      at: NEW_A,
    });
  });

  it("is kept as it is stored where nothing in it moves", () => {
    const kept = { box: '{ "at" :  "' + A + '" }' };
    const groups = ["pages", "people"].map(to => [box(link("at", to))]);
    expect(moved(groups, kept)).toEqual(kept);
  });
});
