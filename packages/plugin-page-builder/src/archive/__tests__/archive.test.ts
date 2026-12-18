/**
 * The Page Builder's archive hook, read as core reads it: every table in
 * exactly one place, every column labelled, each options row labelled by
 * its name, and a `blocks` value's components and media moved where an
 * import moved them, with nothing else in the document touched.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  createBlockRegistry,
  type BlockDocument,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import type { PluginFieldReference } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { pageBuilder } from "../../plugin";
import { PAGE_BUILDER_TABLES } from "../../schema/tables";
import { exposureLookups } from "../../transfer/transfer-references";
import { blocksReferences, ComponentExposures } from "../blocks-references";
import { siteOptionLabel } from "../site-options";

function archive() {
  const declared = pageBuilder().contributes?.archive;
  if (declared === undefined) throw new Error("the page builder has no hook");
  return declared;
}

const CARD = "test/archive-card";
const COMPONENT = "0190f5d2-6c1a-7b3e-9f00-0000000000c1";
const COMPONENT_HERE = "0190f5d2-6c1a-7b3e-9f00-0000000000c9";
const PHOTO = "0190f5d2-6c1a-7b3e-9f00-0000000000a1";
const PHOTO_HERE = "0190f5d2-6c1a-7b3e-9f00-0000000000a9";
const PICKED = "0190f5d2-6c1a-7b3e-9f00-0000000000b1";
const PICKED_HERE = "0190f5d2-6c1a-7b3e-9f00-0000000000b9";

/** A registry holding one block with a media prop. */
function registry() {
  const blocks = createBlockRegistry();
  blocks.register(
    [
      {
        name: CARD,
        version: 1,
        description: "A card with a photo.",
        example: { props: {} },
        render: () => null,
        props: { photo: { type: "media" }, caption: { type: "text" } },
        defaultProps: { caption: "" },
      },
    ] as never,
    { source: "test" } as never
  );
  return blocks;
}

/** The component placed below, as this site holds it after the import. */
const definition: ComponentDocument = {
  formatVersion: 1,
  kind: "component",
  nodes: [{ id: "img", type: CARD, version: 1, props: {} }],
  exposed: [
    {
      id: "pic",
      label: "Picture",
      nodeId: "img",
      propPath: "photo",
      type: "image",
    },
    {
      id: "cap",
      label: "Caption",
      nodeId: "img",
      propPath: "caption",
      type: "text",
    },
  ],
};

/** A page holding a card and a placement of the component. */
function page(): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    settings: {
      styles: { base: { base: { color: { $token: "color.page" } } } },
    },
    nodes: [
      {
        id: "card",
        type: CARD,
        version: 1,
        props: { photo: PHOTO, caption: PICKED },
        classes: ["c-card"],
        styles: {
          base: { tablet: { padding: { top: { $token: "space.lg" } } } },
        },
        visibility: { devices: { phone: false } },
      },
      {
        id: "copy",
        type: COMPONENT_INSTANCE_TYPE,
        version: 1,
        props: {
          componentId: COMPONENT,
          overrides: { pic: PICKED, cap: PHOTO },
        },
      },
    ],
    assets: { mediaIds: [PHOTO] },
  };
}

/** What an import gave the component and the two media items. */
function at(reference: PluginFieldReference): string | undefined {
  if (!("collection" in reference)) return undefined;
  const moved: Record<string, string> = {
    [`components:${COMPONENT}`]: COMPONENT_HERE,
    [`media:${PHOTO}`]: PHOTO_HERE,
    [`media:${PICKED}`]: PICKED_HERE,
  };
  return moved[`${reference.collection}:${reference.id}`];
}

describe("the Page Builder's archive hook", () => {
  it("puts every table the plugin keeps in exactly one place", () => {
    const declared = archive();
    const archived = Object.keys(declared.tables ?? {});
    const derived = declared.derived?.tables ?? [];
    for (const table of PAGE_BUILDER_TABLES) {
      const places = [archived, derived].filter(each =>
        each.includes(table.name)
      );
      expect(places, table.name).toHaveLength(1);
    }
    expect([...archived, ...derived].sort()).toEqual(
      PAGE_BUILDER_TABLES.map(table => table.name).sort()
    );
  });

  it("labels every column of each table it archives, and no other", () => {
    for (const [name, table] of Object.entries(archive().tables ?? {})) {
      const definition = PAGE_BUILDER_TABLES.find(each => each.name === name);
      expect(Object.keys(table.labels).sort(), name).toEqual(
        (definition?.columns ?? []).map(column => column.key).sort()
      );
    }
  });

  it("labels each options row by its name", () => {
    const backupOnly = { label: "runtime", keptInBackups: true };
    expect(
      Object.fromEntries(
        [
          "site-css",
          "site-css:0001",
          "starter",
          "filled-header",
          "filled-footer",
          "choices-read-carried",
          "binding-uses-filled",
          "address-claims-settled",
          "composition-graph-lock",
          "fonts-folder",
          "empty-seed-pages-moved",
          "spacing-mode",
          "custom-word-colours",
        ].map(name => [name, siteOptionLabel(name)])
      )
    ).toEqual({
      "site-css": "settings",
      "site-css:0001": "settings",
      starter: backupOnly,
      "filled-header": backupOnly,
      "filled-footer": backupOnly,
      "choices-read-carried": backupOnly,
      "binding-uses-filled": "runtime",
      "address-claims-settled": "runtime",
      "composition-graph-lock": "runtime",
      "fonts-folder": "runtime",
      "empty-seed-pages-moved": "runtime",
      "spacing-mode": "runtime",
      "custom-word-colours": "settings",
    });
  });

  it("moves a page's component and an image chosen through it that the index leaves out, and nothing core's walker reads", () => {
    const shape = blocksReferences(registry());
    const exposures = new ComponentExposures(
      exposureLookups([{ id: COMPONENT_HERE, content: definition }])
    );
    const asked: string[] = [];
    const before = page();
    const moved = shape.visit(
      before,
      reference => {
        if ("collection" in reference) {
          asked.push(`${reference.collection}:${reference.id}`);
        }
        return at(reference);
      },
      exposures
    );
    const expected = page();
    const [, copy] = expected.nodes;
    // The card's photo is in the index, so core's walker moves it: never
    // handed to the shape.
    copy.props = {
      componentId: COMPONENT_HERE,
      // The image exposure moves; the text one, holding a media id's
      // spelling, is text and stays.
      overrides: { pic: PICKED_HERE, cap: PHOTO },
    };
    expected.assets = { mediaIds: [PHOTO, PICKED_HERE] };
    expect(moved).toEqual(expected);
    expect(asked.sort()).toEqual([
      `components:${COMPONENT}`,
      `media:${PICKED}`,
    ]);
    // The value handed in is left as it was.
    expect(before).toEqual(page());
  });

  it("hands no media over for a document with no index, whose every id core's walker reads", () => {
    const shape = blocksReferences(registry());
    const exposures = new ComponentExposures(
      exposureLookups([{ id: COMPONENT_HERE, content: definition }])
    );
    const asked: string[] = [];
    const { assets: _assets, ...unindexed } = page();
    shape.visit(
      unindexed,
      reference => {
        if ("collection" in reference) asked.push(reference.collection);
        return at(reference);
      },
      exposures
    );
    expect(asked).toEqual(["components"]);
  });

  it("moves the images a component's variants set, with an index or without", () => {
    const shape = blocksReferences(registry());
    // The component's own definition, a variant setting its picture, as an
    // archive carries it: core's walker reads none of `variants`.
    const withVariant = (indexed: boolean): ComponentDocument => ({
      ...definition,
      variants: {
        dark: { label: "Dark", overrides: { pic: PICKED, cap: PHOTO } },
      },
      ...(indexed ? { assets: { mediaIds: [PICKED] } } : {}),
    });
    for (const indexed of [false, true]) {
      const moved = shape.visit(
        withVariant(indexed),
        at,
        undefined
      ) as ComponentDocument;
      // The image exposure moves; the text one, holding a media id's
      // spelling, is text and stays.
      expect(moved.variants?.dark.overrides, String(indexed)).toEqual({
        pic: PICKED_HERE,
        cap: PHOTO,
      });
    }
  });

  it("reads a placement's image settings only from the component's definition", () => {
    const shape = blocksReferences(registry());
    const moved = shape.visit(page(), at, undefined) as BlockDocument;
    // Without the definition the image setting is not known for one.
    expect(moved.nodes[1].props).toEqual({
      componentId: COMPONENT_HERE,
      overrides: { pic: PICKED, cap: PHOTO },
    });
  });

  it("answers the value it was given when nothing moved", () => {
    const shape = blocksReferences(registry());
    const value = page();
    expect(shape.visit(value, () => undefined, undefined)).toBe(value);
    expect(shape.visit("not a document", at, undefined)).toBe("not a document");
  });
});
