/**
 * A Divider with no width of its own fills its parent's content width: its
 * block defaults carry the width, so a page stored before draws it too. A
 * Divider with a width of its own renders as it did: its markup is the same
 * and its own width still decides, the sheet changing only in the defaults'
 * rule, which its own width outranks.
 *
 * How wide each is drawn in each parent (a Stack, centered or not, a Row, a
 * Grid) is measured in a browser: `e2e/tests/builder-divider-fills.spec.ts`.
 */
import {
  BASE_BREAKPOINT,
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";
import { resolvePageStyles } from "../styles";

import { divider } from "./divider";
import { coreBlocks } from "./index";

const CONTEXT = {
  breakpoints: {
    viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
    container: [],
  },
};

/**
 * The Divider's block defaults before it filled its parent, held as they
 * were written: a line, and no width.
 */
const DEFAULTS_BEFORE = {
  base: {
    base: {
      margin: { blockStart: "0", blockEnd: "0" },
      border: {
        width: {
          blockStart: "1px",
          blockEnd: "0",
          inlineStart: "0",
          inlineEnd: "0",
        },
        style: "solid",
        color: { $token: "color.border" },
      },
    },
  },
} as const;

const now = createBlockResolver(coreBlocks as AnyBlockDefinition[]);
const before = createBlockResolver(
  coreBlocks.map(block =>
    block.name === divider.name
      ? { ...block, baseStyles: DEFAULTS_BEFORE }
      : block
  ) as AnyBlockDefinition[]
);

/** A centered Stack holding one Divider with these base values. */
function pageWith(own?: Record<string, unknown>): BlockDocument {
  const line: BlockNode = {
    id: "d",
    type: "core/divider",
    version: 1,
    props: {},
    ...(own === undefined ? {} : { styles: { base: { base: own } } }),
  } as BlockNode;
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "s",
        type: "core/section",
        version: 1,
        props: {},
        styles: {
          base: {
            base: {
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
            },
          },
        },
        slots: { children: [line] },
      } as BlockNode,
    ],
  };
}

function sheet(
  document: BlockDocument,
  blocks: ReturnType<typeof createBlockResolver>
): string {
  return resolvePageStyles(document, undefined, CONTEXT, blocks).css ?? "";
}

/** The page's markup, without React's streaming scripts. */
async function markup(
  document: BlockDocument,
  blocks: ReturnType<typeof createBlockResolver>
): Promise<string> {
  const stream = await renderToReadableStream(
    <PageRenderer
      document={document}
      blocks={blocks}
      context={createStandaloneContext({})}
    />
  );
  const html = await new Response(stream).text();
  return html.replace(/<script>[\s\S]*?<\/script>/g, "");
}

/** The Divider's block-default rule in a sheet. */
function defaultsRule(css: string): string | undefined {
  return css
    .split("\n")
    .find(line => line.includes(":where(.nx-bt-core--divider)"));
}

describe("a Divider's block defaults", () => {
  it("fill its parent's width, and give way first in a Row", () => {
    const rule = defaultsRule(sheet(pageWith(), now));
    expect(rule).toContain("width: 100%");
    expect(rule).toContain("flex-shrink: 1000000");
  });

  it("change a stored Divider with no width by those declarations alone", async () => {
    const page = pageWith({ margin: { blockStart: "24px" } });
    expect(await markup(page, now)).toBe(await markup(page, before));
    // The width brings the compile's sized flag with it, which only the
    // site sheet's content-width rule reads, on the containers wearing its
    // class: never on a Divider.
    expect(
      sheet(page, now)
        .replace("flex-shrink: 1000000; ", "")
        .replace("; width: 100%; --nx-sized-width: 1", "")
    ).toBe(sheet(page, before));
  });
});

describe("a Divider with a width of its own", () => {
  const page = pageWith({ width: "200px" });

  it("renders the same markup as before", async () => {
    const html = await markup(page, now);
    expect(html).toContain("<hr");
    expect(html).toBe(await markup(page, before));
  });

  it("keeps its own width rule as it was, which outranks the defaults", () => {
    const after = sheet(page, now);
    const was = sheet(page, before);
    // Every rule but the defaults' is the same, its own width's among them.
    const others = (css: string) =>
      css.split("\n").filter(line => line !== defaultsRule(css));
    expect(others(after)).toEqual(others(was));
    const own = others(after).find(line => line.includes("width: 200px"));
    expect(own).toBeDefined();
    // Block defaults sit inside `:where()`, weightless, so a block's own
    // value wins whatever the order.
    expect(defaultsRule(after)).toMatch(/^\.nx-pb-page :where\(/);
  });
});
