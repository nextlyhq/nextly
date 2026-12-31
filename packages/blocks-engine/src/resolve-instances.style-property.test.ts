/**
 * A component's style property: a copy wears the block style its own value,
 * else its variant's, names, else the component's own, with any shared style
 * the block also wears kept. Worn only against the site's block styles: a
 * resolution without them, or a style the block's type no longer has, draws
 * the component's default.
 */
import { describe, expect, it } from "vitest";

import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  EXPOSED_PROPERTY_TYPES,
  MAX_CLASSES_PER_NODE,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
  type ExposedProperty,
} from "./document";
import {
  instanceExposure,
  resolveComponentInstances,
  variantPreview,
  type ResolvedBlockNode,
} from "./resolve-instances";
import {
  blockStyleIndex,
  OWN_BLOCK_STYLE,
  STYLE_PROP_PATH,
} from "./style/component-style";
import type { NamedClass } from "./style/named-class";

const style = (
  id: string,
  orderIndex: number,
  blockType?: string
): NamedClass => ({
  id,
  slug: id,
  orderIndex,
  styles: {},
  ...(blockType === undefined ? {} : { blockType }),
});

const DARK = style("chip-dark", 1, "core/button");
const YELLOW = style("chip-yellow", 2, "core/button");
const OUTLINE = style("chip-outline", 3, "core/button");
const SECTION_DARK = style("section-dark", 4, "core/section");
const ROUNDED = style("rounded", 5);
const LIBRARY: readonly NamedClass[] = [
  DARK,
  YELLOW,
  OUTLINE,
  SECTION_DARK,
  ROUNDED,
];

const chipButton: BlockNode = {
  id: "button",
  type: "core/button",
  version: 1,
  props: { text: "News" },
  classes: ["chip-dark", "rounded"],
};

const styleProperty: ExposedProperty = {
  id: "look",
  label: "Style",
  nodeId: "button",
  propPath: STYLE_PROP_PATH,
  type: "style",
};

const CHIP: ComponentDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "component",
  nodes: [chipButton],
  exposed: [styleProperty],
  variants: {
    active: { label: "Active", overrides: { look: "chip-yellow" } },
  },
};

const placement = (id: string, props: Record<string, unknown> = {}) => ({
  id,
  type: COMPONENT_INSTANCE_TYPE,
  version: 1,
  props: { componentId: "chip", ...props },
});

const page = (nodes: BlockNode[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

const definitions = (doc: ComponentDocument = CHIP) =>
  new Map<string, BlockDocument>([["chip", doc]]);

/** The classes each copy's button wears, in page order. */
function wornClasses(
  doc: BlockDocument,
  /** The site's styles, or `null` for a reader that passes none. */
  namedClasses: readonly NamedClass[] | null = LIBRARY,
  definition: ComponentDocument = CHIP
): (string[] | undefined)[] {
  const composed = resolveComponentInstances(doc, definitions(definition), {
    ...(namedClasses === null ? {} : { namedClasses }),
  });
  return (composed.document.nodes as ResolvedBlockNode[]).map(
    node => node.classes
  );
}

describe("the engine's property types", () => {
  it("hold a block style and no color", () => {
    expect(EXPOSED_PROPERTY_TYPES).toContain("style");
    expect(
      EXPOSED_PROPERTY_TYPES.filter(type => /colou?r/i.test(type))
    ).toEqual([]);
  });
});

describe("resolving a style property", () => {
  it("wears the copy's own value, then its variant's, then the component's", () => {
    const doc = page([
      placement("plain"),
      placement("active", { variant: "active" }),
      placement("own", { overrides: { look: "chip-outline" } }),
      placement("both", {
        variant: "active",
        overrides: { look: "chip-outline" },
      }),
    ]);
    expect(wornClasses(doc)).toEqual([
      ["chip-dark", "rounded"],
      ["chip-yellow", "rounded"],
      ["chip-outline", "rounded"],
      ["chip-outline", "rounded"],
    ]);
  });

  it("seven chips stay Dark and one is Active, all from one component", () => {
    const chips = Array.from({ length: 8 }, (_, at) =>
      placement(`chip-${String(at)}`, at === 3 ? { variant: "active" } : {})
    );
    const worn = wornClasses(page(chips));
    expect(worn.filter(c => c?.[0] === "chip-dark")).toHaveLength(7);
    expect(worn[3]).toEqual(["chip-yellow", "rounded"]);
  });

  it("takes the block style off for the block's own look and keeps the shared style", () => {
    expect(
      wornClasses(
        page([placement("p", { overrides: { look: OWN_BLOCK_STYLE } })])
      )
    ).toEqual([["rounded"]]);
    expect(
      wornClasses(
        page([placement("p", { overrides: { look: { $unset: true } } })])
      )
    ).toEqual([["rounded"]]);
  });

  it("draws the component's default for a style the site no longer has", () => {
    const withoutYellow = LIBRARY.filter(cls => cls.id !== "chip-yellow");
    expect(
      wornClasses(page([placement("p", { variant: "active" })]), withoutYellow)
    ).toEqual([["chip-dark", "rounded"]]);
  });

  it("draws the component's default for a style bound to another block type", () => {
    expect(
      wornClasses(
        page([placement("p", { overrides: { look: "section-dark" } })])
      )
    ).toEqual([["chip-dark", "rounded"]]);
    expect(
      wornClasses(page([placement("p", { overrides: { look: "rounded" } })]))
    ).toEqual([["chip-dark", "rounded"]]);
  });

  it("guesses nothing without the site's styles: the component's default draws", () => {
    expect(
      wornClasses(page([placement("p", { variant: "active" })]), null)
    ).toEqual([["chip-dark", "rounded"]]);
  });

  it("keeps the component's style where wearing another would pass the classes a block is read for", () => {
    // A block already listing as many classes as a node is read for, none a
    // block style of its type: one more would push one it wears off the end.
    const full = Array.from(
      { length: MAX_CLASSES_PER_NODE },
      (_, at) => `shared-${String(at)}`
    );
    const crowded: ComponentDocument = {
      ...CHIP,
      nodes: [{ ...chipButton, classes: full }],
    };
    const crowdedLibrary = [
      ...LIBRARY,
      ...full.map((id, at) => style(id, 10 + at)),
    ];
    expect(
      wornClasses(
        page([placement("p", { variant: "active" })]),
        crowdedLibrary,
        crowded
      )
    ).toEqual([full]);
  });

  it("ignores a stored value that is not a string", () => {
    expect(
      wornClasses(page([placement("p", { overrides: { look: 7 } })]))
    ).toEqual([["chip-dark", "rounded"]]);
  });

  it("leaves a component with no style property exactly as before", () => {
    const plain: ComponentDocument = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "component",
      nodes: [chipButton],
      exposed: [
        {
          id: "label",
          label: "Label",
          nodeId: "button",
          propPath: "text",
          type: "text",
        },
      ],
    };
    const doc = page([placement("p", { overrides: { label: "Sport" } })]);
    const withLibrary = resolveComponentInstances(doc, definitions(plain), {
      namedClasses: LIBRARY,
    });
    const without = resolveComponentInstances(doc, definitions(plain));
    expect(JSON.stringify(withLibrary.document)).toBe(
      JSON.stringify(without.document)
    );
    // Nothing asked for a block style, so a reader may reuse it under any.
    expect(withLibrary.readsBlockStyles).toBeUndefined();
  });

  it("says when a copy asked for a block style, with or without the site's styles", () => {
    const doc = page([placement("p", { variant: "active" })]);
    expect(resolveComponentInstances(doc, definitions()).readsBlockStyles).toBe(
      true
    );
    expect(
      resolveComponentInstances(doc, definitions(), { namedClasses: LIBRARY })
        .readsBlockStyles
    ).toBe(true);
  });
});

describe("a style property in the editor's views", () => {
  it("reads the copy's own and variant values, and nothing from the component without the site's styles", () => {
    const own = instanceExposure(
      CHIP,
      placement("p", { overrides: { look: "chip-outline" } })
    ).properties[0];
    expect(own).toMatchObject({ source: "instance", value: "chip-outline" });
    const variant = instanceExposure(
      CHIP,
      placement("p", { variant: "active" })
    ).properties[0];
    expect(variant).toMatchObject({ source: "variant", value: "chip-yellow" });
    const none = instanceExposure(CHIP, placement("p")).properties[0];
    expect(none).toMatchObject({ source: "definition", value: undefined });
  });

  it("previews a variant's style in the component's own view", () => {
    const preview = variantPreview(CHIP, "active", blockStyleIndex(LIBRARY));
    expect(preview.nodes[0]?.classes).toEqual(["chip-yellow", "rounded"]);
    // Without the site's styles the preview keeps the component's own.
    expect(variantPreview(CHIP, "active").nodes[0]?.classes).toEqual([
      "chip-dark",
      "rounded",
    ]);
  });
});
