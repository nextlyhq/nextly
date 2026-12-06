/**
 * The Article start, judged as a save of the template judges it: the
 * engine's own rules for the document, then what each connection reads
 * (a field the collection declares, of a kind the block takes), the fields
 * its visibility conditions check, and the field its Entry content draws,
 * each against the collection the template draws. A generated start the
 * save would refuse would leave the create refused.
 */
import {
  createBlockRegistry,
  type BindingFieldShape,
  type BlockDocument,
  type ListFields,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import type { PluginFieldValidateArgs } from "@nextlyhq/plugin-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  newBindingIssues,
  type DeclaredShapesReader,
} from "../fields/binding-judgement";
import { validateBlocksValue } from "../fields/blocks-validator";
import { newEntryContentIssues } from "../fields/entry-content-judgement";
import {
  newConditionIssues,
  type TemplateTargets,
} from "../fields/list-query-judgement";

import { articleStartOf } from "./article-start";
import { entryBlocksFieldsOf } from "./entry-content-fields";

/** The playground's Posts, as its registry record declares it. */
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

/** The same fields as a binding and a condition read them. */
const POST_SHAPES: readonly BindingFieldShape[] = [
  { name: "id", type: "text" },
  { name: "title", type: "text" },
  { name: "slug", type: "text" },
  { name: "editorMode", type: "select", options: ["standard", "page-builder"] },
  { name: "content", type: "richText" },
  { name: "sections", type: "blocks" },
  { name: "featuredImage", type: "upload", relationTo: "media" },
  { name: "publishedAt", type: "date", dateOnly: true },
];

const blocks = createBlockRegistry();
beforeAll(() => {
  blocks.register([...coreBlocks], { source: "article-start-judgement" });
});
afterAll(() => {
  blocks.clear();
});

const shapesOf: DeclaredShapesReader = async ref =>
  "collection" in ref && ref.collection === "posts" ? POST_SHAPES : undefined;

const POST_FIELDS: ListFields = {
  declared: new Set(POST_SHAPES.map(shape => shape.name)),
  readable: POST_SHAPES,
};

const templates: TemplateTargets = {
  collection: "templates",
  fields: ["collection", "entryCollection"],
  storedTargetsOf: async () => new Map(),
};

/** A new template of Posts, as the create writes it. */
function createWrite(): PluginFieldValidateArgs {
  return {
    data: { collection: "posts" },
    req: {},
    path: "content",
    field: { name: "content", type: "blocks" },
    write: {
      kind: "collection",
      slug: "templates",
      inTransaction: false,
      readStored: async () => ({ kind: "absent" }),
    },
  } as unknown as PluginFieldValidateArgs;
}

/** Every issue a template save finds in `document`, by code. */
async function issuesOf(
  document: BlockDocument,
  blocksFields = entryBlocksFieldsOf(POSTS)
): Promise<string[]> {
  const args = createWrite();
  const label = "Collection template";
  const site = {
    fieldsOf: async (collection: string) =>
      collection === "posts" ? POST_FIELDS : undefined,
    templates,
    storedForms: async () => ({ readable: true, forms: [] }) as const,
  };
  const found = [
    ...validateBlocksValue(
      document,
      args.path,
      label,
      { kinds: ["template"] },
      blocks
    ),
    ...(await newBindingIssues(document, args, label, {
      blocks,
      shapesOf,
      templates,
      storedForms: site.storedForms,
    })),
    ...(await newConditionIssues(document, args, label, site)),
    ...(await newEntryContentIssues(document, args, label, {
      templates,
      storedForms: site.storedForms,
      blocksFieldsOf: async () => ({
        fields: blocksFields,
        label: "Posts",
      }),
    })),
  ];
  return found.map(issue => issue.code);
}

describe("the Article start, judged as a save of the template", () => {
  it("passes every judgement for the playground's Posts", async () => {
    const { document } = articleStartOf(POSTS, POST_FIELDS);
    // Both bodies are there, each shown on the post's editor choice.
    expect(JSON.stringify(document)).toContain('"field":"editorMode"');
    expect(document.nodes.length).toBeGreaterThan(0);
    expect(await issuesOf(document)).toEqual([]);
  });

  it("refuses the same start with a connection the collection can't fill (the control)", async () => {
    const { document } = articleStartOf(
      {
        ...POSTS,
        fields: POSTS.fields.map(field =>
          field.name === "featuredImage" ? { ...field, name: "photo" } : field
        ),
      },
      POST_FIELDS
    );
    expect(await issuesOf(document)).not.toEqual([]);
  });

  it("refuses the same start with a body condition on a field the posts lack (the control)", async () => {
    // Made against fields that hold a "mode" the posts don't have.
    const record = {
      ...POSTS,
      fields: POSTS.fields.map(field =>
        "admin" in field
          ? { ...field, admin: { condition: { field: "mode", equals: "x" } } }
          : field
      ),
    };
    const { document } = articleStartOf(record, {
      declared: new Set([...POST_FIELDS.declared, "mode"]),
      readable: [...POST_SHAPES, { name: "mode", type: "text" }],
    });
    const codes = await issuesOf(document);
    expect(codes).toContain("condition-field-unknown");
  });

  it("refuses the same start where its Entry content names no blocks field of the posts (the control)", async () => {
    const { document } = articleStartOf(POSTS, POST_FIELDS);
    expect(await issuesOf(document, [])).toEqual([
      "ENTRY_CONTENT_FIELD_UNKNOWN",
    ]);
  });
});
