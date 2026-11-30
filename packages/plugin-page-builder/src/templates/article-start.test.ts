/**
 * The Article start, generated from a collection's fields: a date, a
 * Heading, an Image and the body, each connected to the collection's own
 * field, and each left out where the collection has no such field. Where it
 * has both kinds of body, each is shown only for the entries that use it.
 *
 * That the save accepts what is generated is proved by
 * `article-start.judgement.test.ts`.
 */
import type {
  BindingFieldShape,
  BlockNode,
  ListFields,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { articleStartOf, startReadsVisitorFields } from "./article-start";

/** The playground's Posts: a title, an image, a date and both kinds of body. */
const POSTS = {
  slug: "posts",
  labels: { singular: "Post", plural: "Posts" },
  admin: { useAsTitle: "title" },
  fields: [
    { name: "title", type: "text", required: true },
    { name: "slug", type: "text" },
    {
      name: "editorMode",
      type: "select",
      options: [
        { label: "Standard editor", value: "standard" },
        { label: "Page Builder", value: "page-builder" },
      ],
    },
    {
      name: "content",
      type: "richText",
      admin: { condition: { field: "editorMode", equals: "standard" } },
    },
    {
      name: "sections",
      type: "blocks",
      admin: { condition: { field: "editorMode", equals: "page-builder" } },
    },
    { name: "featuredImage", type: "upload", relationTo: "media" },
    { name: "publishedAt", type: "date" },
  ],
};

/** Every block of a document, depth first, in document order. */
function blocksOf(nodes: readonly BlockNode[]): BlockNode[] {
  return nodes.flatMap(node => [
    node,
    ...blocksOf(Object.values(node.slots ?? {}).flat()),
  ]);
}

/**
 * What visitors may read of a test collection: every field it declares, as
 * a condition reads it. `only` narrows the readable ones to those named.
 */
function visitorsOf(record: unknown, only?: readonly string[]): ListFields {
  const fields = (record as { fields: Record<string, unknown>[] }).fields;
  const shapes = fields.flatMap((field): BindingFieldShape[] => {
    if (typeof field.name !== "string" || typeof field.type !== "string") {
      return [];
    }
    const options = Array.isArray(field.options)
      ? field.options.map(option =>
          typeof option === "string"
            ? option
            : String((option as { value: unknown }).value)
        )
      : undefined;
    return [
      {
        name: field.name,
        type: field.type,
        ...(options === undefined ? {} : { options }),
      },
    ];
  });
  return {
    declared: new Set(["id", ...shapes.map(shape => shape.name)]),
    readable: shapes.filter(
      shape => only === undefined || only.includes(shape.name)
    ),
  };
}

/** The blocks inside the article's column, as type and what each connects. */
function partsOf(record: unknown, visitors = visitorsOf(record)) {
  return blocksOf(articleStartOf(record, visitors).document.nodes)
    .filter(node => !["core/section", "core/box"].includes(node.type))
    .map(node => ({
      type: node.type,
      ...(node.bindings === undefined ? {} : { bindings: node.bindings }),
      ...(node.props.field === undefined ? {} : { field: node.props.field }),
      ...(node.visibility === undefined
        ? {}
        : { shownWhen: node.visibility.conditions }),
    }));
}

const withFields = (fields: readonly unknown[]) => ({ ...POSTS, fields });
const without = (...names: string[]) =>
  withFields(POSTS.fields.filter(field => !names.includes(field.name)));

describe("the Article start of a collection with every field", () => {
  it("connects a date, the title, the image and both bodies, in that order", () => {
    expect(partsOf(POSTS)).toEqual([
      {
        type: "core/text",
        bindings: {
          text: {
            $bind: "publishedAt",
            format: { type: "date", options: { dateStyle: "long" } },
          },
        },
      },
      { type: "core/heading", bindings: { text: { $bind: "title" } } },
      { type: "core/image", bindings: { mediaId: { $bind: "featuredImage" } } },
      {
        type: "core/entry-content",
        field: "sections",
        shownWhen: [
          [{ field: "editorMode", op: "equals", value: "page-builder" }],
        ],
      },
      {
        type: "core/rich-text",
        bindings: { content: { $bind: "content" } },
        shownWhen: [[{ field: "editorMode", op: "equals", value: "standard" }]],
      },
    ]);
    expect(articleStartOf(POSTS).connects).toEqual([
      "title",
      "image",
      "date",
      "body",
    ]);
  });

  it("is one contained Section holding one narrow, centred column, in the site's variables", () => {
    const [section, ...rest] = articleStartOf(POSTS).document.nodes;
    expect(rest).toEqual([]);
    expect(section?.type).toBe("core/section");
    expect(section?.props).toMatchObject({ contained: true });
    const column = section?.slots?.children ?? [];
    expect(column.map(node => node.type)).toEqual(["core/box"]);
    expect(column[0]?.styles?.base?.base).toMatchObject({
      gap: { $token: "space.stack" },
      margin: { inlineStart: "auto", inlineEnd: "auto" },
    });
    // The page's main heading, drawn at the site's own h1.
    const heading = blocksOf([section as BlockNode]).find(
      node => node.type === "core/heading"
    );
    expect(heading?.props).toEqual({ text: "", level: "h1" });
    // The date reads as the few words over a heading, in the site's colour.
    const date = blocksOf([section as BlockNode]).find(
      node => node.type === "core/text"
    );
    expect(date?.styles?.base?.base).toMatchObject({
      color: { $token: "color.primary" },
      textTransform: "uppercase",
    });
  });

  it("is a template document, holding nothing but its blocks", () => {
    const { document } = articleStartOf(POSTS);
    expect(Object.keys(document).sort()).toEqual([
      "formatVersion",
      "kind",
      "nodes",
    ]);
    expect(document.kind).toBe("template");
  });
});

describe("a part whose field the collection lacks", () => {
  it("leaves the Image out where there is no image field", () => {
    const parts = partsOf(without("featuredImage"));
    expect(parts.map(part => part.type)).toEqual([
      "core/text",
      "core/heading",
      "core/entry-content",
      "core/rich-text",
    ]);
    expect(articleStartOf(without("featuredImage")).connects).toEqual([
      "title",
      "date",
      "body",
    ]);
  });

  it("with only a rich-text body, connects a Rich text block to it, shown for every entry, and no Entry content", () => {
    const parts = partsOf(without("sections", "editorMode"));
    expect(parts.map(part => part.type)).toEqual([
      "core/text",
      "core/heading",
      "core/image",
      "core/rich-text",
    ]);
    expect(parts[3]).toEqual({
      type: "core/rich-text",
      bindings: { content: { $bind: "content" } },
    });
  });

  it("with only a Page Builder body, draws it in Entry content, shown for every entry", () => {
    const parts = partsOf(without("content"));
    expect(parts.at(-1)).toEqual({
      type: "core/entry-content",
      field: "sections",
    });
  });

  it("leaves the date out where there is none, and the title where it is not text", () => {
    const record = withFields([
      { name: "number", type: "number" },
      { name: "body", type: "richText" },
    ]);
    const numbered = { ...record, admin: { useAsTitle: "number" } };
    expect(partsOf(numbered).map(part => part.type)).toEqual([
      "core/rich-text",
    ]);
    expect(articleStartOf(numbered).connects).toEqual(["body"]);
  });

  it("leaves the title out where the title field holds several values", () => {
    const record = withFields([
      { name: "names", type: "text", hasMany: true },
      { name: "body", type: "richText" },
    ]);
    const listed = { ...record, admin: { useAsTitle: "names" } };
    expect(partsOf(listed).map(part => part.type)).toEqual(["core/rich-text"]);
    expect(articleStartOf(listed).connects).toEqual(["body"]);
  });

  it("is an empty template where the collection has nothing to connect", () => {
    const start = articleStartOf(
      withFields([{ name: "count", type: "number" }])
    );
    expect(start.connects).toEqual([]);
    expect(start.document.nodes).toEqual([]);
    expect(start.document.kind).toBe("template");
  });

  it("is an empty template for a record that is not one", () => {
    expect(articleStartOf(null).connects).toEqual([]);
    expect(articleStartOf(null).document.nodes).toEqual([]);
  });
});

describe("which field fills each part", () => {
  it("takes the first image upload, skipping one that holds several or no pictures", () => {
    const parts = partsOf(
      withFields([
        { name: "gallery", type: "upload", relationTo: "media", hasMany: true },
        {
          name: "brochure",
          type: "upload",
          relationTo: "media",
          mimeTypes: "application/pdf",
        },
        {
          name: "cover",
          type: "upload",
          relationTo: "media",
          mimeTypes: "image/png,image/jpeg",
        },
        { name: "hero", type: "upload", relationTo: "media" },
      ])
    );
    expect(parts).toEqual([
      { type: "core/image", bindings: { mediaId: { $bind: "cover" } } },
    ]);
  });

  it("prefers an image from the media library, which pages draw by default, over one from another collection", () => {
    expect(
      partsOf(
        withFields([
          { name: "logo", type: "upload", relationTo: "images" },
          { name: "cover", type: "upload", relationTo: "media" },
        ])
      )
    ).toEqual([
      { type: "core/image", bindings: { mediaId: { $bind: "cover" } } },
    ]);
    // With none from the library, the other collection's is still used: a
    // site may draw its pages' images from it.
    expect(
      partsOf(
        withFields([{ name: "logo", type: "upload", relationTo: "images" }])
      )
    ).toEqual([
      { type: "core/image", bindings: { mediaId: { $bind: "logo" } } },
    ]);
  });

  it("takes the first date that is a day, skipping a time of day, and shows a month as one", () => {
    const parts = partsOf(
      withFields([
        {
          name: "opensAt",
          type: "date",
          admin: { date: { pickerAppearance: "timeOnly" } },
        },
        {
          name: "issue",
          type: "date",
          admin: { date: { pickerAppearance: "monthOnly" } },
        },
        { name: "publishedAt", type: "date" },
      ])
    );
    // A date field holding several dates is passed over too: it can't fill
    // one line of text.
    expect(
      partsOf(
        withFields([
          { name: "dates", type: "date", hasMany: true },
          { name: "publishedAt", type: "date" },
        ])
      ).map(part => part.bindings)
    ).toEqual([
      {
        text: {
          $bind: "publishedAt",
          format: { type: "date", options: { dateStyle: "long" } },
        },
      },
    ]);
    expect(parts).toEqual([
      {
        type: "core/text",
        bindings: {
          text: {
            $bind: "issue",
            format: {
              type: "date",
              options: { year: "numeric", month: "long" },
            },
          },
        },
      },
    ]);
  });

  it("reads a field inside an unnamed group, which is stored on the entry, and not one inside a repeater", () => {
    const parts = partsOf(
      withFields([
        { type: "repeater", fields: [{ name: "slide", type: "upload" }] },
        { type: "group", fields: [{ name: "photo", type: "upload" }] },
      ])
    );
    expect(parts).toEqual([
      { type: "core/image", bindings: { mediaId: { $bind: "photo" } } },
    ]);
  });

  it("shows each of two bodies where it has content, when neither field says when it is used", () => {
    const parts = partsOf(
      withFields([
        { name: "body", type: "richText" },
        { name: "layout", type: "blocks" },
      ])
    );
    expect(parts).toEqual([
      {
        type: "core/entry-content",
        field: "layout",
        shownWhen: [[{ field: "layout", op: "exists" }]],
      },
      {
        type: "core/rich-text",
        bindings: { content: { $bind: "body" } },
        shownWhen: [[{ field: "body", op: "exists" }]],
      },
    ]);
  });

  it("reads the admin's condition on the field, as the admin reads it, as the condition a block takes", () => {
    const bodies = (condition: Record<string, unknown>) =>
      partsOf(
        withFields([
          { name: "mode", type: "select", options: ["a", "b"] },
          { name: "body", type: "richText", admin: { condition } },
          { name: "layout", type: "blocks" },
        ])
      ).at(-1)?.shownWhen;
    expect(
      bodies({ field: "mode", operator: "notEquals", value: "b" })
    ).toEqual([[{ field: "mode", op: "not_equals", value: "b" }]]);
    expect(bodies({ field: "mode", operator: "isNotEmpty" })).toEqual([
      [{ field: "mode", op: "exists" }],
    ]);
    expect(bodies({ field: "mode", operator: "isEmpty" })).toEqual([
      [{ field: "mode", op: "not_exists" }],
    ]);
    // The older shape, which the admin reads as `equals`.
    expect(bodies({ field: "mode", equals: "a" })).toEqual([
      [{ field: "mode", op: "equals", value: "a" }],
    ]);
  });

  it("falls back to where the body has content where the admin's test and a block's would differ", () => {
    const record = (condition: Record<string, unknown>) =>
      withFields([
        { name: "kind", type: "text" },
        { name: "rank", type: "number" },
        { name: "body", type: "richText", admin: { condition } },
        { name: "layout", type: "blocks" },
      ]);
    const hasContent = [[{ field: "body", op: "exists" }]];
    const bodyOf = (condition: Record<string, unknown>) =>
      partsOf(record(condition)).at(-1)?.shownWhen;
    // The admin matches words with their case and a block without, so
    // "Blocks" would show one body in the form and the other on the page.
    expect(bodyOf({ field: "kind", operator: "contains", value: "x" })).toEqual(
      hasContent
    );
    expect(
      bodyOf({ field: "kind", operator: "notContains", value: "x" })
    ).toEqual(hasContent);
    // The admin orders values only as numbers, which a date is not, and a
    // block orders dates too: an order is kept out on every field.
    expect(
      bodyOf({ field: "rank", operator: "greaterThan", value: 1 })
    ).toEqual(hasContent);
    expect(bodyOf({ field: "rank", operator: "lessThan", value: 1 })).toEqual(
      hasContent
    );
  });

  it("falls back where an empty value, or a field holding several, would be read differently", () => {
    const record = (condition: Record<string, unknown>) =>
      withFields([
        { name: "kind", type: "text" },
        { name: "labels", type: "text", hasMany: true },
        { name: "body", type: "richText", admin: { condition } },
        { name: "layout", type: "blocks" },
      ]);
    const hasContent = [[{ field: "body", op: "exists" }]];
    const bodyOf = (condition: Record<string, unknown>) => {
      const made = record(condition);
      const visitors = visitorsOf(made);
      // The text field holding several values, as a visitor reads it.
      const readable = visitors.readable.map(shape =>
        shape.name === "labels" ? { ...shape, hasMany: true as const } : shape
      );
      return partsOf(made, { ...visitors, readable }).at(-1)?.shownWhen;
    };
    // The admin reads a missing value as "" and so equal to it; a block
    // reads every empty value as equal to nothing.
    expect(bodyOf({ field: "kind", equals: "" })).toEqual(hasContent);
    expect(bodyOf({ field: "kind", operator: "notEquals", value: "" })).toEqual(
      hasContent
    );
    // The admin reads an empty list as set; a block reads it as empty.
    expect(bodyOf({ field: "labels", operator: "isNotEmpty" })).toEqual(
      hasContent
    );
    // The control: a value that is set is carried over.
    expect(bodyOf({ field: "kind", equals: "long" })).toEqual([
      [{ field: "kind", op: "equals", value: "long" }],
    ]);
  });

  it("falls back to where the body has content when the save would refuse the admin's condition", () => {
    const bodies = (condition: Record<string, unknown>, only?: string[]) => {
      const record = withFields([
        { name: "mode", type: "select", options: ["a", "b"] },
        { name: "body", type: "richText", admin: { condition } },
        { name: "layout", type: "blocks" },
      ]);
      return partsOf(record, visitorsOf(record, only)).at(-1)?.shownWhen;
    };
    const hasContent = [[{ field: "body", op: "exists" }]];
    // A choice can't be searched for words.
    expect(bodies({ field: "mode", operator: "contains", value: "a" })).toEqual(
      hasContent
    );
    // An operator a block's condition has no match for.
    expect(
      bodies({ field: "mode", operator: "startsWith", value: "a" })
    ).toEqual(hasContent);
    // A field the collection doesn't have.
    expect(bodies({ field: "gone", equals: "a" })).toEqual(hasContent);
    // A field visitors may not read: whether the block shows would say it.
    expect(bodies({ field: "mode", equals: "a" }, ["body", "layout"])).toEqual(
      hasContent
    );
  });

  it("shows both bodies for every entry where visitors may read neither, or what they read is not known", () => {
    const record = withFields([
      { name: "body", type: "richText" },
      { name: "layout", type: "blocks" },
    ]);
    const shown = (parts: ReturnType<typeof partsOf>) =>
      parts.map(part => part.shownWhen);
    expect(shown(partsOf(record, visitorsOf(record, [])))).toEqual([
      undefined,
      undefined,
    ]);
    const unknown = blocksOf(articleStartOf(record).document.nodes);
    expect(unknown.some(node => node.visibility !== undefined)).toBe(false);
  });

  it("reads what visitors see only where it has both kinds of body", () => {
    expect(startReadsVisitorFields(POSTS)).toBe(true);
    expect(startReadsVisitorFields(without("content"))).toBe(false);
    expect(startReadsVisitorFields(without("sections"))).toBe(false);
  });
});

describe("the start is a copy", () => {
  it("gives every block a new id each time, so no two templates share one", () => {
    const ids = (record: unknown) =>
      blocksOf(articleStartOf(record).document.nodes).map(node => node.id);
    const first = ids(POSTS);
    const second = ids(POSTS);
    expect(new Set([...first, ...second]).size).toBe(first.length * 2);
  });

  it("shares no object with a later start, so editing one template changes no other", () => {
    const first = articleStartOf(POSTS).document;
    const heading = blocksOf(first.nodes).find(
      node => node.type === "core/heading"
    );
    if (heading === undefined) throw new Error("no heading");
    heading.props.text = "Edited";
    (heading.bindings as Record<string, unknown>).text = { $bind: "slug" };
    const later = blocksOf(articleStartOf(POSTS).document.nodes).find(
      node => node.type === "core/heading"
    );
    expect(later?.props.text).toBe("");
    expect(later?.bindings).toEqual({ text: { $bind: "title" } });
  });

  it("shares no style with a later start or with the starter pages' parts", () => {
    const dateOf = (record: unknown) =>
      blocksOf(articleStartOf(record).document.nodes).find(
        node => node.type === "core/text"
      );
    const first = dateOf(POSTS)?.styles?.base?.base;
    if (first === undefined) throw new Error("no date styles");
    first.color = "red";
    expect(dateOf(POSTS)?.styles?.base?.base?.color).toEqual({
      $token: "color.primary",
    });
  });
});
