/**
 * A component copy's style property, as every surface that draws a page
 * reads it: the canvas, a preview and the published page all render through
 * this pipeline, and each wears the block style the copy names from the
 * styles the page is drawn with. A preparation a route made without them is
 * not reused for a copy that asked for a block style, and is reused for a
 * page whose copies asked for none.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
  type NamedClass,
  type StyleCompileContext,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { defineBlock } from "./context";
import { PageRenderer } from "./page-renderer";
import { prepareDocument, readStagesFor } from "./prepare-document";
import { createBlockResolver } from "./resolver";

const chip = defineBlock<{ value: string }>({
  name: "test/chip",
  version: 1,
  description: "A chip.",
  example: { props: { value: "x" } },
  defaultProps: { value: "" },
  render: ({ props, className }) => (
    <span className={className}>{props.value}</span>
  ),
});

const resolver = createBlockResolver([chip]);

const style = (
  id: string,
  orderIndex: number,
  blockType?: string
): NamedClass => ({
  id,
  slug: id,
  orderIndex,
  styles: { base: { base: { color: "black" } } },
  ...(blockType === undefined ? {} : { blockType }),
});

const LIBRARY: NamedClass[] = [
  style("chip-dark", 1, "test/chip"),
  style("chip-yellow", 2, "test/chip"),
  style("rounded", 3),
];

const breakpoints = {
  viewport: [{ id: "base", label: "Desktop" }],
  container: [],
};

const CHIP: ComponentDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "component",
  nodes: [
    {
      id: "c",
      type: "test/chip",
      version: 1,
      props: { value: "News" },
      classes: ["chip-dark", "rounded"],
    },
  ],
  exposed: [
    {
      id: "look",
      label: "Style",
      nodeId: "c",
      propPath: "blockStyle",
      type: "style",
    },
  ],
  variants: {
    active: { label: "Active", overrides: { look: "chip-yellow" } },
  },
};

const definitions = new Map<string, BlockDocument>([["chip", CHIP]]);

const placement = (id: string, variant?: string): BlockNode => ({
  id,
  type: COMPONENT_INSTANCE_TYPE,
  version: 1,
  props: {
    componentId: "chip",
    ...(variant === undefined ? {} : { variant }),
  },
});

const page = (nodes: BlockNode[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let html = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += decoder.decode(value, { stream: true });
  }
  return html;
}

/** The look classes each chip wears, in page order. */
function chipLooks(html: string): string[] {
  return [...html.matchAll(/<span class="([^"]*)"/g)].map(match =>
    (match[1] ?? "")
      .split(" ")
      .filter(name => name.startsWith("nx-l-") || name.startsWith("nx-c-"))
      .join(" ")
  );
}

const CHIPS = page([placement("a"), placement("b", "active"), placement("c")]);

describe("a copy's block style, as every surface draws it", () => {
  it("is worn from the site's styles a page is drawn with", async () => {
    const html = await renderToHtml(
      <PageRenderer
        document={CHIPS}
        blocks={resolver}
        definitions={definitions}
        siteStyles={{ breakpoints, classes: LIBRARY }}
      />
    );
    expect(chipLooks(html)).toEqual([
      "nx-l-chip-dark nx-c-rounded",
      "nx-l-chip-yellow nx-c-rounded",
      "nx-l-chip-dark nx-c-rounded",
    ]);
  });

  it("is worn the same from a compile context's styles", async () => {
    const styleContext: StyleCompileContext = {
      breakpoints,
      namedClasses: LIBRARY,
    };
    const html = await renderToHtml(
      <PageRenderer
        document={CHIPS}
        blocks={resolver}
        definitions={definitions}
        styleContext={styleContext}
      />
    );
    expect(chipLooks(html)[1]).toBe("nx-l-chip-yellow nx-c-rounded");
  });

  it("draws the component's own for a style the site no longer has", async () => {
    const html = await renderToHtml(
      <PageRenderer
        document={CHIPS}
        blocks={resolver}
        definitions={definitions}
        siteStyles={{
          breakpoints,
          classes: LIBRARY.filter(cls => cls.id !== "chip-yellow"),
        }}
      />
    );
    expect(chipLooks(html)[1]).toBe("nx-l-chip-dark nx-c-rounded");
  });

  it("is worn even where a route prepared the page without the site's styles", async () => {
    const prepared = prepareDocument(CHIPS, { resolver, definitions });
    expect(prepared).not.toBeNull();
    const html = await renderToHtml(
      <PageRenderer
        document={CHIPS}
        blocks={resolver}
        definitions={definitions}
        prepared={prepared ?? undefined}
        siteStyles={{ breakpoints, classes: LIBRARY }}
      />
    );
    expect(chipLooks(html)[1]).toBe("nx-l-chip-yellow nx-c-rounded");
  });
});

describe("reusing a route's preparation", () => {
  it("reuses it for a page whose copies ask for no block style", () => {
    const plain = page([placement("a")]);
    const plainChip: ComponentDocument = {
      ...CHIP,
      exposed: [],
      variants: {},
    };
    const noStyle = new Map<string, BlockDocument>([["chip", plainChip]]);
    const prepared = prepareDocument(plain, {
      resolver,
      definitions: noStyle,
    });
    const args = { resolver, definitions: noStyle, namedClasses: LIBRARY };
    const first = readStagesFor(plain, args, prepared ?? undefined);
    const again = readStagesFor(plain, args, prepared ?? undefined);
    expect(first?.resolved).toBe(again?.resolved);
  });

  it("never shares a preparation between two renders under different site styles", () => {
    const withYellow = prepareDocument(CHIPS, {
      resolver,
      definitions,
      namedClasses: LIBRARY,
    });
    const withoutYellow = LIBRARY.filter(cls => cls.id !== "chip-yellow");
    const other = readStagesFor(
      CHIPS,
      { resolver, definitions, namedClasses: withoutYellow },
      withYellow ?? undefined
    );
    expect(other?.resolved.nodes[1]?.classes).toEqual(["chip-dark", "rounded"]);
    const same = readStagesFor(
      CHIPS,
      { resolver, definitions, namedClasses: LIBRARY },
      withYellow ?? undefined
    );
    expect(same?.resolved.nodes[1]?.classes).toEqual([
      "chip-yellow",
      "rounded",
    ]);
  });

  it("reuses it for a copy under the same styles held in another list, as each render reconciles them", () => {
    // A route prepares under the site's styles, and the renderer reconciles
    // the same styles into a new list on every render: the route's
    // preparation, and the gating it decided, is the one drawn.
    const prepared = prepareDocument(CHIPS, {
      resolver,
      definitions,
      namedClasses: LIBRARY,
    });
    const first = readStagesFor(
      CHIPS,
      { resolver, definitions, namedClasses: [...LIBRARY] },
      prepared ?? undefined
    );
    const again = readStagesFor(
      CHIPS,
      { resolver, definitions, namedClasses: [...LIBRARY] },
      prepared ?? undefined
    );
    expect(first?.resolved).toBe(again?.resolved);
    expect(first?.resolved.nodes[1]?.classes).toEqual([
      "chip-yellow",
      "rounded",
    ]);
  });

  it("composes again where reordering two styles changes which one is usable", () => {
    // Two styles sharing a name: the library's order decides which one the
    // page can wear, so the same ids in another order are other styles.
    const clash = { ...LIBRARY[1]!, slug: "chip-dark", orderIndex: 0 };
    const darkFirst: NamedClass[] = [
      { ...LIBRARY[0]!, orderIndex: 1 },
      { ...clash, orderIndex: 2 },
      LIBRARY[2]!,
    ];
    const yellowFirst: NamedClass[] = [
      { ...LIBRARY[0]!, orderIndex: 2 },
      { ...clash, orderIndex: 1 },
      LIBRARY[2]!,
    ];
    const prepared = prepareDocument(CHIPS, {
      resolver,
      definitions,
      namedClasses: yellowFirst,
    });
    expect(
      readStagesFor(
        CHIPS,
        { resolver, definitions, namedClasses: yellowFirst },
        prepared ?? undefined
      )?.resolved.nodes[1]?.classes
    ).toEqual(["chip-yellow", "rounded"]);
    expect(
      readStagesFor(
        CHIPS,
        { resolver, definitions, namedClasses: darkFirst },
        prepared ?? undefined
      )?.resolved.nodes[1]?.classes
    ).toEqual(["chip-dark", "rounded"]);
  });

  it("composes again for a copy that asked for one", () => {
    const prepared = prepareDocument(CHIPS, { resolver, definitions });
    const args = { resolver, definitions, namedClasses: LIBRARY };
    const first = readStagesFor(CHIPS, args, prepared ?? undefined);
    expect(first?.readsBlockStyles).toBe(true);
    expect(first?.resolved.nodes[1]?.classes).toEqual([
      "chip-yellow",
      "rounded",
    ]);
  });
});
