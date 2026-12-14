/**
 * The document as a structure an author can see.
 *
 * Driven through the real registry, because what a block is CALLED comes from
 * it — a stub would restate the label rule and keep agreeing after the registry
 * changed what a definition means.
 *
 * @module layers.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  hasBlock,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
  settingBindingKey,
} from "@nextlyhq/blocks-engine";

import {
  ancestorIds,
  blockNameOf,
  componentTitles,
  filterLayers,
  layerLabel,
  layersOf,
  pathTo,
  regionsTo,
  slotRowsIn,
  type ComponentTitleOf,
  type LayerNode,
  type LayersDevice,
} from "./layers";

const base = {
  version: 1,
  description: "A block.",
  example: { props: {} },
  render: () => null,
};

afterEach(clearBlocks);

/**
 * Registers the fixture blocks, and may be called more than once in a test.
 *
 * Registration refuses a redefinition, so a helper that builds a document by
 * calling this would throw the second time a test needed one.
 */
function register() {
  if (hasBlock("core/heading")) return;
  registerBlocks(
    [
      { ...base, name: "core/heading", editor: { label: "Heading" } },
      { ...base, name: "core/text", editor: { label: "Text" } },
      {
        ...base,
        name: "core/section",
        editor: { label: "Section" },
        slots: { children: {} },
      },
      {
        ...base,
        name: "core/box",
        editor: { label: "Box" },
        slots: { children: {} },
      },
      // No `editor.label`, so its name has to be humanised rather than shown
      // raw. This is the block that separates the shared label rule from the
      // weaker `?? node.type` one.
      { ...base, name: "acme/collection-loop", slots: { children: {} } },
    ] as never,
    { source: "layers-test" }
  );
}

function node(
  id: string,
  type: string,
  extra: Partial<BlockNode> = {}
): BlockNode {
  return { id, type, version: 1, props: {}, ...extra } as BlockNode;
}

function documentOf(nodes: BlockNode[]): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes } as BlockDocument;
}

describe("layerLabel", () => {
  it("prefers the instance name the author wrote", () => {
    register();
    expect(layerLabel(node("a", "core/heading", { name: "Page title" }))).toBe(
      "Page title"
    );
  });

  it("falls back to the block's name, humanised", () => {
    // THE case for sharing one label rule. `editor.label ?? node.type` would
    // put `acme/collection-loop` on the row while the palette offered
    // "Collection loop" — the same block under two names in one editor.
    register();
    expect(layerLabel(node("a", "acme/collection-loop"))).toBe(
      "Collection loop"
    );
    expect(layerLabel(node("b", "core/heading"))).toBe("Heading");
  });

  it("ignores a name that is only whitespace", () => {
    // A blank row cannot be told from its neighbours and cannot be typed to,
    // so an empty name is not a name.
    register();
    expect(layerLabel(node("a", "core/heading", { name: "   " }))).toBe(
      "Heading"
    );
  });

  it("reads the label from the lookup a caller names, not the registry", () => {
    // A surface that registers nothing resolves blocks through its own
    // resolver. Asked of the registry there, a block labelled "Hero" would be
    // humanised from its type and named differently than the editor names it.
    const hero = { name: "acme/hero-banner", editor: { label: "Hero" } };
    const lookup = (type: string) =>
      type === hero.name ? (hero as never) : undefined;

    expect(layerLabel(node("a", "acme/hero-banner"), lookup)).toBe("Hero");
    expect(
      layerLabel(node("b", "acme/hero-banner", { name: "Top" }), lookup)
    ).toBe("Top");
  });
});

describe("a component placement's name", () => {
  // A placement is one node of the engine's own type, so the type says only
  // that it IS a placement. What the author placed is the component, which
  // only the library can name.
  const placement = (
    id: string,
    componentId: unknown,
    extra: Partial<BlockNode> = {}
  ) =>
    node(id, "nextly/component-instance", { props: { componentId }, ...extra });
  const titles = componentTitles([
    { id: "cmp-hero", title: "Hero banner" },
    { id: "cmp-blank", title: "   " },
  ]);

  it("is the component's title", () => {
    expect(layerLabel(placement("a", "cmp-hero"), undefined, titles)).toBe(
      "Hero banner"
    );
  });

  it("is the name the author gave the placement, over the title", () => {
    expect(
      layerLabel(
        placement("a", "cmp-hero", { name: "Top banner" }),
        undefined,
        titles
      )
    ).toBe("Top banner");
  });

  it('is "Component" when nothing names the component', () => {
    // Not the type humanised: "Component instance" names the engine's
    // mechanism, which is not a word an author used for anything.
    expect(layerLabel(placement("a", "cmp-gone"), undefined, titles)).toBe(
      "Component"
    );
    expect(layerLabel(placement("b", "cmp-blank"), undefined, titles)).toBe(
      "Component"
    );
    expect(layerLabel(placement("c", "cmp-hero"))).toBe("Component");
    // A stored id that is not a string reaches no lookup.
    expect(layerLabel(placement("d", 42), undefined, titles)).toBe("Component");
  });

  describe("a copy nobody renamed, by its own first text", () => {
    // Eight copies of one component would otherwise read eight times alike.
    const chip = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "t",
          type: "core/text",
          version: 1,
          props: { text: "Default" },
        },
      ],
      exposed: [
        {
          id: "label",
          label: "Label",
          nodeId: "t",
          propPath: "text",
          type: "text",
        },
      ],
    } as unknown as ComponentDocument;
    const plain = {
      formatVersion: 1,
      kind: "component",
      nodes: [{ id: "d", type: "core/divider", version: 1, props: {} }],
    } as unknown as ComponentDocument;
    const library = componentTitles([
      { id: "cmp-chip", title: "Category chip", document: chip },
      { id: "cmp-plain", title: "Rule", document: plain },
    ]);
    const copy = (
      id: string,
      overrides?: Record<string, unknown>,
      extra = {}
    ) =>
      node(id, "nextly/component-instance", {
        props:
          overrides === undefined
            ? { componentId: "cmp-chip" }
            : { componentId: "cmp-chip", overrides },
        ...extra,
      });

    it("names a copy with its own text after the component", () => {
      expect(
        layerLabel(copy("a", { label: "Excavators" }), undefined, library)
      ).toBe("Category chip · Excavators");
    });

    it("names a copy that keeps the component's text by that text", () => {
      expect(layerLabel(copy("b"), undefined, library)).toBe(
        "Category chip · Default"
      );
    });

    it("names a copy of a component with no text by the component alone", () => {
      const rule = node("c", "nextly/component-instance", {
        props: { componentId: "cmp-plain" },
      });
      expect(layerLabel(rule, undefined, library)).toBe("Rule");
    });

    it("shortens a long text and reads a text of many lines as one", () => {
      const long = "A".repeat(60);
      const label = layerLabel(copy("e", { label: long }), undefined, library);
      expect(label.startsWith("Category chip · ")).toBe(true);
      // Capped, so the component's name is never pushed out of the row.
      expect(label.length).toBeLessThanOrEqual("Category chip · ".length + 40);
      expect(label.endsWith("…")).toBe(true);
      expect(
        layerLabel(
          copy("f", { label: "Line one\n  Line two" }),
          undefined,
          library
        )
      ).toBe("Category chip · Line one Line two");
    });

    it("names a copy whose text is bound to a field by the component alone", () => {
      // Its stored words are not what the page draws there.
      const bound = copy(
        "g",
        { label: "Excavators" },
        {
          bindings: {
            [settingBindingKey("label")]: { kind: "field", path: "title" },
          },
        }
      );
      expect(layerLabel(bound, undefined, library)).toBe("Category chip");
    });

    it("names a copy by the text the page draws when two exposures write it", () => {
      // "label" and "caption" write the same text; only the later one is
      // overridden, so it is in force and "label" reports a stale default.
      const twice = {
        ...chip,
        exposed: [
          ...(chip as unknown as { exposed: unknown[] }).exposed,
          {
            id: "caption",
            label: "Caption",
            nodeId: "t",
            propPath: "text",
            type: "text",
          },
        ],
      } as unknown as ComponentDocument;
      const shared = componentTitles([
        { id: "cmp-chip", title: "Category chip", document: twice },
      ]);
      expect(
        layerLabel(copy("h", { caption: "Dumpers" }), undefined, shared)
      ).toBe("Category chip · Dumpers");
    });

    it("skips a text in a block the copy hides, for one the page draws", () => {
      // The first text sits in a box this copy hides; its words are not on
      // the page, so the copy is named by the next text, which is.
      const card = {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "top",
            type: "core/box",
            version: 1,
            props: {},
            slots: {
              children: [
                {
                  id: "eyebrow",
                  type: "core/text",
                  version: 1,
                  props: { text: "New" },
                },
              ],
            },
          },
          { id: "t", type: "core/text", version: 1, props: { text: "Card" } },
        ],
        exposed: [
          {
            id: "eyebrow",
            label: "Eyebrow",
            nodeId: "eyebrow",
            propPath: "text",
            type: "text",
          },
          {
            id: "title",
            label: "Title",
            nodeId: "t",
            propPath: "text",
            type: "text",
          },
          {
            id: "showTop",
            label: "Show top",
            nodeId: "top",
            propPath: "visibility",
            type: "visibility",
          },
        ],
      } as unknown as ComponentDocument;
      const cards = componentTitles([
        { id: "cmp-card", title: "Offer card", document: card },
      ]);
      const placed = (id: string, overrides: Record<string, unknown>) =>
        node(id, "nextly/component-instance", {
          props: { componentId: "cmp-card", overrides },
        });
      expect(
        layerLabel(
          placed("i", { eyebrow: "Sale", title: "Dumpers", showTop: false }),
          undefined,
          cards
        )
      ).toBe("Offer card · Dumpers");
      // The control: shown, the first text names it.
      expect(
        layerLabel(
          placed("j", { eyebrow: "Sale", title: "Dumpers" }),
          undefined,
          cards
        )
      ).toBe("Offer card · Sale");
    });

    it("skips a text the component itself gates, unless the copy shows it", () => {
      // The definition gates its first text with a condition; nothing on
      // this copy shows it, so the page withholds it and the next text names
      // the copy. A copy that turns it on is named by it again.
      const gated = {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "promo",
            type: "core/text",
            version: 1,
            props: { text: "Members only" },
            visibility: { conditions: [[{ field: "status", op: "exists" }]] },
          },
          { id: "t", type: "core/text", version: 1, props: { text: "Card" } },
        ],
        exposed: [
          {
            id: "promo",
            label: "Promo",
            nodeId: "promo",
            propPath: "text",
            type: "text",
          },
          {
            id: "title",
            label: "Title",
            nodeId: "t",
            propPath: "text",
            type: "text",
          },
          {
            id: "showPromo",
            label: "Show promo",
            nodeId: "promo",
            propPath: "visibility",
            type: "visibility",
          },
        ],
      } as unknown as ComponentDocument;
      const cards = componentTitles([
        { id: "cmp-gated", title: "Offer card", document: gated },
      ]);
      const placed = (id: string, overrides: Record<string, unknown>) =>
        node(id, "nextly/component-instance", {
          props: { componentId: "cmp-gated", overrides },
        });
      expect(
        layerLabel(placed("k", { title: "Dumpers" }), undefined, cards)
      ).toBe("Offer card · Dumpers");
      expect(
        layerLabel(
          placed("l", { title: "Dumpers", showPromo: true }),
          undefined,
          cards
        )
      ).toBe("Offer card · Members only");
    });

    it("names a copy by the component alone where its own block binds the text", () => {
      // The component's text block is bound to a field: the page draws the
      // field's words, so the stored fallback names nothing.
      const boundChip = {
        ...chip,
        nodes: [
          {
            id: "t",
            type: "core/text",
            version: 1,
            props: { text: "Fallback" },
            bindings: { text: { kind: "field", path: "title" } },
          },
        ],
      } as unknown as ComponentDocument;
      const lookup = componentTitles([
        { id: "cmp-chip", title: "Category chip", document: boundChip },
      ]);
      expect(
        layerLabel(copy("m", { label: "Excavators" }), undefined, lookup)
      ).toBe("Category chip");
      // The control: unbound, the same copy is named by its text.
      expect(
        layerLabel(copy("m", { label: "Excavators" }), undefined, library)
      ).toBe("Category chip · Excavators");
    });

    it("cuts a long text between characters, never inside an emoji", () => {
      // 38 letters, then an emoji whose two UTF-16 units straddle the cut a
      // count of code units would make.
      const text = `${"A".repeat(38)}😀 and many more words after it`;
      const label = layerLabel(copy("n", { label: text }), undefined, library);
      expect(label).toBe(`Category chip · ${"A".repeat(38)}😀…`);
      // No half of a surrogate pair is left anywhere in the name.
      expect(label).not.toMatch(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
      );
    });

    it("marks where a copy's text starts in its row, from the lookup itself", () => {
      const document = documentOf([copy("r", { label: "Excavators" })]);
      const [row] = layersOf(document, library);
      expect(row?.label).toBe("Category chip · Excavators");
      expect(row?.copyText).toBe("Excavators");
    });

    it("marks it too when the lookup and the tree come from two copies of this module", async () => {
      // The package ships this module in more than one entry: a host builds
      // the lookup from one and draws Layers from another. Each import below
      // is a fresh module, as two bundles are.
      vi.resetModules();
      const one = await import("./layers");
      vi.resetModules();
      const other = await import("./layers");
      expect(other.layersOf).not.toBe(one.layersOf);
      const lookup = one.componentTitles([
        { id: "cmp-chip", title: "Category chip", document: chip },
      ]);
      const document = documentOf([copy("s", { label: "Telehandlers" })]);
      const [row] = other.layersOf(document, lookup);
      expect(row?.copyText).toBe("Telehandlers");
    });

    it("skips a text relayed to a component placed inside this one", () => {
      // The outer card relays a setting to the chip placed inside it; what
      // the page draws there is the chip's own business (it may gate or
      // hide it), so the copy is named by its own text instead.
      const card = {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "inner",
            type: "nextly/component-instance",
            version: 1,
            props: { componentId: "cmp-chip" },
          },
          { id: "t", type: "core/text", version: 1, props: { text: "Card" } },
        ],
        exposed: [
          {
            id: "relay",
            label: "Chip label",
            nodeId: "inner",
            propPath: "overrides.label",
            type: "text",
          },
          {
            id: "title",
            label: "Title",
            nodeId: "t",
            propPath: "text",
            type: "text",
          },
        ],
      } as unknown as ComponentDocument;
      const cards = componentTitles([
        { id: "cmp-card", title: "Offer card", document: card },
      ]);
      const placed = node("o", "nextly/component-instance", {
        props: {
          componentId: "cmp-card",
          overrides: { relay: "Members only", title: "Dumpers" },
        },
      });
      expect(layerLabel(placed, undefined, cards)).toBe("Offer card · Dumpers");
    });

    it("reads a stored component with malformed entries without throwing", () => {
      // Stored content reaches the editor unvalidated: a null or a number
      // among the blocks, and a slot that is not a list, are skipped.
      const broken = {
        formatVersion: 1,
        kind: "component",
        nodes: [
          null,
          7,
          {
            id: "t",
            type: "core/text",
            version: 1,
            props: { text: "Card" },
            slots: { children: "not a list", other: [null] },
          },
        ],
        exposed: [
          {
            id: "title",
            label: "Title",
            nodeId: "t",
            propPath: "text",
            type: "text",
          },
        ],
      } as unknown as ComponentDocument;
      const lookup = componentTitles([
        { id: "cmp-broken", title: "Offer card", document: broken },
      ]);
      const placed = node("p", "nextly/component-instance", {
        props: { componentId: "cmp-broken", overrides: { title: "Dumpers" } },
      });
      expect(() => layerLabel(placed, undefined, lookup)).not.toThrow();
      expect(layerLabel(placed, undefined, lookup)).toBe(
        "Offer card · Dumpers"
      );
    });

    it("keeps the name an author gave a copy", () => {
      expect(
        layerLabel(
          copy("d", { label: "Excavators" }, { name: "Top chip" }),
          undefined,
          library
        )
      ).toBe("Top chip");
    });
  });

  it("reads the same in the tree and the trail", () => {
    register();
    const document = documentOf([
      node("box", "core/box", {
        slots: { children: [placement("a", "cmp-hero")] },
      }),
    ]);

    expect(layersOf(document, titles)[0].children[0].label).toBe("Hero banner");
    expect(pathTo(document, "a", titles).map(row => row.label)).toEqual([
      "Box",
      "Hero banner",
    ]);
  });

  it("reads the same on the canvas's tag, found by address anywhere in the page", () => {
    register();
    const document = documentOf([
      node("box", "core/box", {
        slots: { children: [placement("a", "cmp-hero")] },
      }),
    ]);

    expect(blockNameOf(document, "a", titles)).toBe("Hero banner");
    expect(blockNameOf(document, "box", titles)).toBe("Box");
    // An address the page no longer holds names nothing.
    expect(blockNameOf(document, "gone", titles)).toBeUndefined();
  });

  it("reads the page once for every name the canvas asks, and again only for a new page", () => {
    register();
    const document = documentOf([
      node("box", "core/box", {
        slots: {
          children: [placement("a", "cmp-hero"), placement("b", "cmp-hero")],
        },
      }),
    ]);
    const asked = vi.fn(titles);
    // The canvas asks for a placement's name every time it draws its frame.
    for (let draw = 0; draw < 3; draw += 1) {
      expect(blockNameOf(document, "a", asked)).toBe("Hero banner");
    }
    expect(blockNameOf(document, "b", asked)).toBe("Hero banner");
    expect(blockNameOf(document, "box", asked)).toBe("Box");
    // One read of the page named every placement on it, once each, however
    // often a name was asked.
    expect(asked).toHaveBeenCalledTimes(2);
    // An edit is a new page, read afresh.
    const edited = documentOf([placement("a", "cmp-blank")]);
    expect(blockNameOf(edited, "a", asked)).toBe("Component");
  });

  it("names the placement holding a lock by its title", () => {
    register();
    const document = documentOf([
      placement("a", "cmp-hero", {
        locked: true,
        slots: { children: [node("t", "core/text")] },
      }),
    ]);

    expect(layersOf(document, titles)[0].children[0].lockedBy).toBe(
      "Hero banner"
    );
  });
});

describe("a row nobody named, by what it holds", () => {
  /** A heading with words. */
  function heading(id: string, text: string, extra: Partial<BlockNode> = {}) {
    return node(id, "core/heading", { props: { text }, ...extra });
  }

  /** A section holding the blocks given. */
  function section(id: string, ...inside: BlockNode[]): BlockNode {
    return node(id, "core/section", { slots: { children: inside } });
  }

  const labels = (nodes: BlockNode[]) =>
    layersOf(documentOf(nodes)).map(row => row.rowLabel);

  it("reads its type and the first heading inside, at any depth", () => {
    register();
    const tree = layersOf(
      documentOf([
        section(
          "s",
          node("t", "core/text", { props: { text: "Not a heading" } }),
          node("box", "core/box", {
            slots: {
              children: [
                heading("h1", "How it works"),
                heading("h2", "A later heading"),
              ],
            },
          })
        ),
      ])
    );
    // The first heading in the order the page draws it, past a text and
    // into a box: a rule reading only direct children, or the last heading,
    // names it otherwise.
    expect(tree[0]?.rowLabel).toBe("Section · How it works");
    expect(tree[0]?.children[1]?.rowLabel).toBe("Box · How it works");
    // The heading is the end of the name the row keeps in view.
    expect(tree[0]?.copyText).toBe("How it works");
  });

  it("reads a heading drawn inside Rich text, as the page's outline does", () => {
    register();
    // The page's outline counts a heading written inside a Rich text
    // passage, so the band holding one is named by it too: a rule reading
    // only Heading blocks calls it "Section 1".
    const passage = node("p", "core/rich-text", {
      props: {
        content: {
          root: {
            type: "root",
            children: [
              {
                type: "paragraph",
                children: [{ type: "text", text: "Before it" }],
              },
              {
                type: "heading",
                tag: "h2",
                children: [{ type: "text", text: "Plans and prices" }],
              },
            ],
          },
        },
      },
    });
    expect(labels([section("s", passage)])).toEqual([
      "Section · Plans and prices",
    ]);
  });

  it("reads its type and its place among the blocks of its type beside it, holding no heading", () => {
    register();
    // Four sections and a text between them: the fourth section holds no
    // heading and is the fourth section, not the fifth block.
    expect(
      labels([
        section("a", heading("ha", "Your books, done by Friday")),
        section("b", heading("hb", "Less time in spreadsheets")),
        node("t", "core/text"),
        section("c", heading("hc", "How it works")),
        section("d", node("dt", "core/text")),
      ])
    ).toEqual([
      "Section · Your books, done by Friday",
      "Section · Less time in spreadsheets",
      "Text 1",
      "Section · How it works",
      "Section 4",
    ]);
  });

  it("counts places among the blocks beside it, not across the page", () => {
    register();
    const tree = layersOf(
      documentOf([
        section("a", node("a1", "core/text"), node("a2", "core/text")),
        section("b", node("b1", "core/text")),
      ])
    );
    expect(tree.map(row => row.children.map(child => child.rowLabel))).toEqual([
      ["Text 1", "Text 2"],
      ["Text 1"],
    ]);
  });

  it("names a heading by its own words, on one line and cut short", () => {
    register();
    expect(
      labels([
        heading("a", "How it\nworks"),
        heading("b", "A heading whose words run on far past what a row shows"),
      ])
    ).toEqual([
      "Heading · How it works",
      "Heading · A heading whose words run on far past w…",
    ]);
  });

  it("passes over a heading with no words of its own", () => {
    register();
    expect(
      labels([
        // Blank: nothing to read.
        section("a", heading("ha", "   ")),
        // Bound to a field: the page draws the entry's words, not these.
        section(
          "b",
          heading("hb", "Placeholder", {
            bindings: { text: { field: "title" } } as never,
          }),
          heading("hb2", "Drawn words")
        ),
      ])
    ).toEqual(["Section 1", "Section · Drawn words"]);
  });

  it("keeps the name its author gave", () => {
    register();
    const tree = layersOf(
      documentOf([
        node("a", "core/section", {
          name: "Pricing",
          slots: { children: [heading("h", "How it works")] },
        }),
      ])
    );
    expect(tree[0]?.rowLabel).toBe("Pricing");
    expect(tree[0]?.name).toBe("Pricing");
  });

  it("is Layers' own: the label the trail and the toolbar read stays the block's name", () => {
    register();
    const document = documentOf([section("a", heading("h", "How it works"))]);
    expect(layersOf(document)[0]?.rowLabel).toBe("Section · How it works");
    expect(pathTo(document, "h").map(row => row.label)).toEqual([
      "Section",
      "Heading",
    ]);
    expect(blockNameOf(document, "a")).toBe("Section");
  });

  it("is found by a search for the heading it reads", () => {
    register();
    const tree = layersOf(
      documentOf([
        section("a", heading("ha", "Pricing plans")),
        section("b", heading("hb", "How it works")),
      ])
    );
    expect(filterLayers(tree, "how it").roots.map(row => row.id)).toEqual([
      "b",
    ]);
  });

  it("names the rows inside a locked or hidden block by that block's row name", () => {
    register();
    const tree = layersOf(
      documentOf([
        node("a", "core/section", {
          locked: true,
          slots: {
            children: [heading("h", "How it works"), node("t", "core/text")],
          },
        }),
      ])
    );
    expect(tree[0]?.children[1]?.lockedBy).toBe("Section · How it works");
  });

  it("reads afresh once the heading's words change", () => {
    register();
    const before = documentOf([section("a", heading("h", "Old words"))]);
    expect(layersOf(before)[0]?.rowLabel).toBe("Section · Old words");
    const after = documentOf([section("a", heading("h", "New words"))]);
    expect(layersOf(after)[0]?.rowLabel).toBe("Section · New words");
  });
});

describe("layersOf", () => {
  it("nests children under the block that holds them", () => {
    register();
    const tree = layersOf(
      documentOf([
        node("box", "core/box", {
          slots: { children: [node("h", "core/heading")] },
        }),
      ])
    );

    expect(tree).toHaveLength(1);
    expect(tree[0]?.id).toBe("box");
    expect(tree[0]?.children.map(c => c.id)).toEqual(["h"]);
  });

  it("reports the badges as three separate facts", () => {
    // Not one "hidden" flag. A block hidden on mobile is fully present on
    // desktop, and a conditional block's presence depends on an entry the
    // editor cannot evaluate — so collapsing these into an eye would state an
    // answer nothing here knows.
    register();
    const tree = layersOf(
      documentOf([
        node("a", "core/heading", { locked: true }),
        node("b", "core/heading", {
          visibility: { devices: { mobile: false, desktop: true } },
        }),
        node("c", "core/heading", {
          visibility: { conditions: [[{ field: "status", op: "eq" }]] },
        }),
      ])
    );

    expect(
      tree.map(n => [n.locked, n.breakpointHidden, n.conditional])
    ).toEqual([
      [true, false, false],
      [false, true, false],
      [false, false, true],
    ]);
  });

  it("does not call a node breakpoint-hidden when every breakpoint shows it", () => {
    // The control for the case above: `devices` being PRESENT is not the same
    // as a breakpoint being off, and an assertion satisfied by the key existing
    // would pass on a node that is visible everywhere.
    register();
    const tree = layersOf(
      documentOf([
        node("a", "core/heading", {
          visibility: { devices: { mobile: true, desktop: true } },
        }),
      ])
    );

    expect(tree[0]?.breakpointHidden).toBe(false);
  });

  it("treats an empty condition group as no condition", () => {
    register();
    const tree = layersOf(
      documentOf([
        node("a", "core/heading", { visibility: { conditions: [] } }),
      ])
    );

    expect(tree[0]?.conditional).toBe(false);
  });

  it("marks exactly the blocks the page's conditions decide, as the engine judges them", () => {
    register();
    const condition = { field: "tier", op: "exists" };
    const tree = layersOf(
      documentOf([
        // A group with no conditions lets everyone through.
        node("open", "core/heading", {
          visibility: { conditions: [[], [condition]] },
        }),
        // Conditions nothing can read still decide: the page leaves it out.
        node("unreadable", "core/heading", {
          visibility: { conditions: "tier" as never },
        }),
        // CONTROL: an ordinary condition.
        node("gated", "core/heading", {
          visibility: { conditions: [[condition]] },
        }),
      ])
    );
    expect(tree.map(each => each.conditional)).toEqual([false, true, true]);
  });

  it("flattens children across slots in document order", () => {
    // Every container in the catalogue declares exactly one slot today, so this
    // pins the behaviour for the block that will eventually declare two: the
    // run is flat and follows the order the document was written in, rather
    // than an alphabetical rearrangement of the region names.
    register();
    const tree = layersOf(
      documentOf([
        node("box", "core/box", {
          slots: {
            zebra: [node("z", "core/heading")],
            alpha: [node("a", "core/text")],
          },
        }),
      ])
    );

    expect(tree[0]?.children.map(c => c.id)).toEqual(["z", "a"]);
  });
});

describe("pathTo and ancestorIds", () => {
  function nested() {
    register();
    return documentOf([
      node("outer", "core/box", {
        slots: {
          children: [
            node("inner", "core/box", {
              slots: { children: [node("leaf", "core/heading")] },
            }),
          ],
        },
      }),
    ]);
  }

  it("reads outermost first and ends with the node itself", () => {
    expect(pathTo(nested(), "leaf").map(n => n.id)).toEqual([
      "outer",
      "inner",
      "leaf",
    ]);
  });

  it("reports nothing for no selection or a node the document lost", () => {
    // Routine rather than exotic: an undo can remove the selected node while
    // the selection stands, and a breadcrumb drawing a broken trail there is
    // worse than one drawing nothing.
    expect(pathTo(nested(), null)).toEqual([]);
    expect(pathTo(nested(), "gone")).toEqual([]);
  });

  it("gives the ancestors WITHOUT the node, which is what has to open", () => {
    // Expanding the node itself would open a branch the author did not ask for
    // — selecting a container should reveal where it sits, not its contents.
    expect(ancestorIds(nested(), "leaf")).toEqual(["outer", "inner"]);
    expect(ancestorIds(nested(), "outer")).toEqual([]);
  });
});

/*
 * The breadcrumb and the selected block's toolbar and keyboard verbs each ask
 * for the path to the selection on every click. A path is read off the whole
 * tree, so the tree is built once per document and asked again after that.
 * Builds are counted through the title lookup, which a build asks once per
 * placement on the page.
 */
describe("the tree a document's paths are read from", () => {
  function counted() {
    register();
    const asked = { count: 0 };
    const titles: ComponentTitleOf = () => {
      asked.count += 1;
      return "Hero banner";
    };
    const document = documentOf([
      node("box", "core/box", {
        slots: {
          children: [
            node("a", "nextly/component-instance", {
              props: { componentId: "cmp-hero" },
            }),
            node("b", "core/heading"),
          ],
        },
      }),
    ]);
    return { asked, titles, document };
  }

  it("is built once for one document, however many paths are asked", () => {
    const { asked, titles, document } = counted();
    expect(pathTo(document, "a", titles).map(row => row.label)).toEqual([
      "Box",
      "Hero banner",
    ]);
    // The control: building the tree asks the lookup.
    expect(asked.count).toBe(1);
    pathTo(document, "b", titles);
    pathTo(document, "a", titles);
    blockNameOf(document, "a", titles);
    expect(asked.count).toBe(1);
    // The untitled tree is its own, built once too.
    expect(pathTo(document, "a").map(row => row.label)).toEqual([
      "Box",
      "Component",
    ]);
    expect(pathTo(document, "a")).toEqual(pathTo(document, "a"));
    expect(pathTo(document, "a")[0]).toBe(pathTo(document, "b")[0]);
  });

  it("is built again for an edited document, another lookup or a block registered", () => {
    const { asked, titles, document } = counted();
    pathTo(document, "a", titles);
    // An edit makes a new document, which is read afresh.
    const edited = documentOf([
      node("box", "core/box", {
        name: "Hero area",
        slots: document.nodes[0]?.slots ?? {},
      }),
    ]);
    expect(pathTo(edited, "a", titles)[0]?.label).toBe("Hero area");
    expect(asked.count).toBe(2);
    // Another lookup names the placement its own way.
    expect(pathTo(document, "a", () => "Footer")[1]?.label).toBe("Footer");
    // A block registered later names its rows from then on.
    expect(pathTo(document, "b")[1]?.label).toBe("Heading");
    clearBlocks();
    registerBlocks(
      [
        { ...base, name: "core/heading", editor: { label: "Title" } },
        {
          ...base,
          name: "core/box",
          editor: { label: "Group" },
          slots: { children: {} },
        },
      ] as never,
      { source: "layers-test" }
    );
    expect(pathTo(document, "b").map(row => row.label)).toEqual([
      "Group",
      "Title",
    ]);
    expect(blockNameOf(document, "b")).toBe("Title");
  });

  it("is not kept for a device, whose rows say where blocks are hidden", () => {
    const { asked, titles, document } = counted();
    const device: LayersDevice = { breakpoints: undefined, id: "desktop" };
    layersOf(document, titles, device);
    layersOf(document, titles, device);
    expect(asked.count).toBe(2);
  });
});

describe("filterLayers", () => {
  function tree() {
    register();
    return layersOf(
      documentOf([
        node("box", "core/box", {
          slots: {
            children: [
              node("h", "core/heading", { name: "Welcome" }),
              node("t", "core/text"),
            ],
          },
        }),
        node("other", "core/heading", { name: "Footer" }),
      ])
    );
  }

  it("returns the tree unchanged for an empty query", () => {
    // The panel renders with no query, and treating that as "match nothing"
    // would show an empty panel on open.
    const roots = tree();
    expect(filterLayers(roots, "  ").roots).toBe(roots);
  });

  it("keeps a match's ancestors even when they do not match", () => {
    // THE case. Dropping them would present "Welcome" as a top-level block and
    // lose the nesting this panel exists to show.
    const result = filterLayers(tree(), "welcome");

    expect(result.roots.map(n => n.id)).toEqual(["box"]);
    expect(result.roots[0]?.children.map(n => n.id)).toEqual(["h"]);
  });

  it("names the ancestors that have to open, and not the matches", () => {
    // A node kept because of a descendant is collapsed and hides the match; a
    // node that matched is already visible where it stands.
    expect(filterLayers(tree(), "welcome").expand).toEqual(["box"]);
  });

  it("keeps a matching container's whole subtree", () => {
    // Searching for a container asks what is inside it. Pruning its children
    // would answer a narrower question than the one typed.
    const result = filterLayers(tree(), "box");

    expect(result.roots.map(n => n.id)).toEqual(["box"]);
    expect(result.roots[0]?.children.map(n => n.id)).toEqual(["h", "t"]);
    expect(result.expand).toEqual([]);
  });

  it("matches the block type as well as the label", () => {
    // An author who knows a block as `core/text` — from the docs, or from an
    // agent's output — should not have to guess the panel's wording.
    const result = filterLayers(tree(), "core/text");

    expect(result.roots[0]?.children.map(n => n.id)).toEqual(["t"]);
  });

  it("returns nothing when nothing matches", () => {
    expect(filterLayers(tree(), "zzz").roots).toEqual([]);
  });

  it("searches rows a host built itself, which carry no row name", () => {
    // The tree's shape is published: a host may build its own rows and
    // search them, and a row with no row name of its own reads its label.
    const own: LayerNode = {
      id: "h",
      type: "core/heading",
      label: "Welcome",
      component: false,
      locked: false,
      conditional: false,
      breakpointHidden: false,
      children: [],
    };
    expect(filterLayers([own], "welcome").roots.map(n => n.id)).toEqual(["h"]);
    expect(filterLayers([own], "zzz").roots).toEqual([]);
  });
});

describe("a lock in the tree", () => {
  it("marks the rows inside a locked block with the name of the block that holds it", () => {
    register();
    const rows = layersOf(
      documentOf([
        node("hero", "core/heading", {
          locked: true,
          name: "Hero",
          slots: {
            children: [
              node("inner", "core/heading", {
                locked: true,
                name: "Inner",
                slots: { children: [node("deep", "core/heading")] },
              }),
            ],
          },
        }),
        node("free", "core/heading"),
      ])
    );
    const [hero, free] = rows;
    const inner = hero?.children[0];
    // A row locked itself says so and is held by nothing; the nearest lock
    // above names a row that is not; a row nothing covers carries neither.
    expect(hero).toMatchObject({ locked: true });
    expect(hero?.lockedBy).toBeUndefined();
    expect(inner).toMatchObject({ locked: true });
    expect(inner?.lockedBy).toBeUndefined();
    expect(inner?.children[0]).toMatchObject({
      locked: false,
      lockedBy: "Inner",
    });
    expect(free?.lockedBy).toBeUndefined();
  });
});

describe("hiddenHere", () => {
  const site = {
    viewport: [
      { id: "tablet", label: "Tablet", maxWidth: 1024 },
      { id: "mobile", label: "Mobile", maxWidth: 640 },
    ],
    container: [],
  };
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "core/heading",
        version: 1,
        props: {},
        // Hidden from Desktop down and shown again on Mobile: Tablet stores
        // nothing and is still hidden.
        visibility: { devices: { base: false, mobile: true } },
      },
    ],
  } as unknown as BlockDocument;

  it("is the block's state on the device asked for, through the cascade", () => {
    const on = (id: string) =>
      layersOf(document, undefined, { breakpoints: site, id })[0]?.hiddenHere;
    expect(on("base")).toBe(true);
    expect(on("tablet")).toBe(true);
    expect(on("mobile")).toBe(false);
  });

  it("is not said at all when no device is asked for", () => {
    expect(layersOf(document)[0]?.hiddenHere).toBeUndefined();
  });

  it("names the hidden block a row is hidden with", () => {
    const nested = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "box",
          type: "core/box",
          version: 1,
          name: "Hero",
          props: {},
          visibility: { devices: { tablet: false } },
          slots: {
            children: [
              { id: "in", type: "core/heading", version: 1, props: {} },
            ],
          },
        },
      ],
    } as unknown as BlockDocument;
    const [box] = layersOf(nested, undefined, {
      breakpoints: site,
      id: "tablet",
    });
    expect(box?.hiddenHere).toBe(true);
    expect(box?.children[0]?.hiddenHere).toBe(false);
    expect(box?.children[0]?.hiddenWith).toBe("Hero");
  });
});

describe("a collection list's regions", () => {
  const list = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "list",
        type: "core/collection-loop",
        version: 1,
        props: {},
        slots: {
          children: [
            { id: "card", type: "core/heading", version: 1, props: {} },
          ],
          empty: [
            {
              id: "none",
              type: "core/heading",
              version: 1,
              props: {},
              name: "No posts",
            },
          ],
        },
      },
    ],
  } as BlockDocument;

  it("names both regions on the list, and the one each child sits in", () => {
    const [row] = layersOf(list);
    expect(row?.slotRows?.map(each => each.label)).toEqual([
      "Each entry",
      "When empty",
    ]);
    expect(row?.children.map(child => [child.id, child.slot])).toEqual([
      ["card", "children"],
      ["none", "empty"],
    ]);
  });

  it("opens the region a match sits in, as it opens the list", () => {
    const tree = layersOf(list);
    const emptyRow = tree[0]?.slotRows?.[1]?.rowId;
    const found = filterLayers(tree, "No posts");
    expect(found.expand).toEqual(["list", emptyRow]);
    expect(regionsTo(list, "none")).toEqual([
      { parentId: "list", slot: "empty", rowId: emptyRow },
    ]);
    expect(slotRowsIn(tree).get(emptyRow ?? "")).toEqual({
      parentId: "list",
      slot: "empty",
    });
    expect(slotRowsIn(tree).has("list")).toBe(false);
  });

  it("gives each region row an id no block of the document has", () => {
    // A stored id may be any string, a row's own spelling too.
    const taken = {
      ...list,
      nodes: [
        ...list.nodes,
        {
          id: "nx-slot:empty:list",
          type: "core/heading",
          version: 1,
          props: {},
        },
      ],
    } as BlockDocument;
    const tree = layersOf(taken);
    const rowIds = tree[0]?.slotRows?.map(row => row.rowId) ?? [];
    expect(rowIds).toHaveLength(2);
    expect(rowIds).not.toContain("nx-slot:empty:list");
    expect(slotRowsIn(tree).has("nx-slot:empty:list")).toBe(false);
  });
});
