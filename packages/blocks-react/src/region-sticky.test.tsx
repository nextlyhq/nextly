// @vitest-environment jsdom
/**
 * A Sticky block at the top of the site header holds at the top of the window
 * on the published page.
 *
 * Sticky keeps a block inside its parent's box, and the header's landmark and
 * page root are only as tall as the header's blocks, so a Sticky block there
 * scrolled away with the page. A header whose top-level blocks include a
 * Sticky one is now drawn with its landmark and page root taking no box of
 * their own (`display: contents`), so the block sticks against the page.
 * Every other header is drawn exactly as before. What the browser then does
 * (the block holding at the top in three engines, the landmark still a
 * banner) is `e2e/tests/menu-header-floating.spec.ts`.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { createElement, Fragment, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks";
import { createStandaloneContext } from "./context";
import { drawWithRegions } from "./page-read-stages";
import { holdsStickyBlock } from "./region-sticky";
import { createBlockResolver } from "./resolver";

const blocks = createBlockResolver(coreBlocks);

async function html(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

function documentOf(nodes: unknown[]): BlockDocument {
  return JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes,
    })
  ) as BlockDocument;
}

const text = (id: string, words: string) => ({
  id,
  type: "core/text",
  version: 1,
  props: { text: words },
});

/** A bar holding the site's name, with these styles. */
const bar = (styles?: unknown) => ({
  id: "bar",
  type: "core/box",
  version: 1,
  props: { as: "div", contained: false },
  ...(styles === undefined ? {} : { styles }),
  slots: { children: [text("brand", "Riverside")] },
});

const sticky = (at = "base", state = "base") => ({
  [at]: {
    [state]: { position: { type: "sticky", inset: { blockStart: "0" } } },
  },
});

/** The header's region and the page, as a site draws them. */
function drawn(header: BlockDocument, area: "header" | "footer" = "header") {
  const shared = { blocks, context: createStandaloneContext({}) };
  return drawWithRegions({
    regions: [
      {
        region: { area, componentId: "region" },
        document: header,
        prepared: null,
      },
    ],
    page: { ...shared, document: documentOf([text("intro", "Welcome")]) },
    shared,
    siteStyles: undefined,
    definitions: new Map(),
  });
}

describe("which headers hold a Sticky block", () => {
  it("is a header whose top-level blocks include one that is Sticky, at any screen size or state", () => {
    expect(holdsStickyBlock(documentOf([bar(sticky())]))).toBe(true);
    expect(
      holdsStickyBlock(
        documentOf([text("notice", "Free delivery"), bar(sticky())])
      )
    ).toBe(true);
    expect(holdsStickyBlock(documentOf([bar(sticky("tablet"))]))).toBe(true);
    expect(holdsStickyBlock(documentOf([bar(sticky("base", "hover"))]))).toBe(
      true
    );
  });

  it("is not a header with no Sticky block, nor one whose Sticky block sits deeper than its top level", () => {
    expect(holdsStickyBlock(documentOf([bar()]))).toBe(false);
    expect(
      holdsStickyBlock(
        documentOf([
          bar({
            base: {
              base: { position: { type: "fixed", inset: { blockStart: "0" } } },
            },
          }),
        ])
      )
    ).toBe(false);
    // Deeper, it sticks inside its own top-level block, as CSS says, and
    // the header around it is drawn as before.
    expect(
      holdsStickyBlock(
        documentOf([
          {
            ...bar(),
            slots: {
              children: [{ ...text("brand", "Riverside"), styles: sticky() }],
            },
          },
        ])
      )
    ).toBe(false);
    // Malformed styles are read as no position at all.
    expect(holdsStickyBlock(documentOf([bar({ base: "sticky" })]))).toBe(false);
    expect(
      holdsStickyBlock(
        documentOf([bar({ base: { base: { position: "sticky" } } })])
      )
    ).toBe(false);
  });
});

describe("a header drawn around the page", () => {
  it("draws a header with no Sticky block exactly as before: its landmark around the page root, nothing added", async () => {
    const [header] = drawn(documentOf([bar()]));
    // The landmark as it was always built, from the same drawn contents.
    const before = createElement(
      "header",
      { "data-nextly-region": "header" },
      (header!.props as { children: ReactElement }).children
    );
    expect(await html(header!)).toBe(await html(before));
    expect(Object.keys(header!.props as object).sort()).toEqual([
      "children",
      "data-nextly-region",
    ]);
  });

  it("lets a Sticky block at the header's top stick against the page: the landmark and its page root take no box", async () => {
    const out = await html(
      createElement(Fragment, null, ...drawn(documentOf([bar(sticky())])))
    );
    window.document.body.innerHTML = out;
    const landmark = window.document.querySelector(
      "header[data-nextly-region]"
    )!;
    expect(landmark.hasAttribute("data-nextly-sticky")).toBe(true);
    const rules = [...window.document.querySelectorAll("style")]
      .map(style => style.textContent ?? "")
      .join("\n");
    const contents = [...rules.matchAll(/([^{}]+)\{display:contents\}/g)].map(
      match => match[1]!
    );
    expect(contents).toHaveLength(1);
    // The landmark and its page root, and no other element.
    expect([...window.document.querySelectorAll(contents[0]!)]).toEqual([
      landmark,
      landmark.querySelector(":scope > .nx-pb-page"),
    ]);
    // Still the header's landmark, holding the header's blocks.
    expect(landmark.tagName).toBe("HEADER");
    expect(landmark.textContent).toContain("Riverside");
  });

  it("keeps the page root's sideways clip on the header's top-level blocks, at no weight, so a slide-in never widens the page", async () => {
    const out = await html(
      createElement(Fragment, null, ...drawn(documentOf([bar(sticky())])))
    );
    window.document.body.innerHTML = out;
    const rules = [...window.document.querySelectorAll("style")]
      .map(style => style.textContent ?? "")
      .join("\n");
    // The page root clips its sideways overflow only where its sheet slides
    // something in; with no box it clips nothing, so its top-level blocks
    // take that same value, whatever it is, and an author's own wins.
    const inheriting = [
      ...rules.matchAll(/([^{}]+)\{overflow-x:inherit\}/g),
    ].map(match => match[1]!);
    expect(inheriting).toHaveLength(1);
    expect(inheriting[0]).toMatch(/^:where\(/);
    const landmark = window.document.querySelector(
      "header[data-nextly-region]"
    )!;
    expect([...window.document.querySelectorAll(inheriting[0]!)]).toEqual([
      ...landmark.querySelectorAll(":scope > .nx-pb-page > :not(style)"),
    ]);
  });

  it("leaves the footer as it was, even with a Sticky block", async () => {
    const [, footer] = drawn(documentOf([bar(sticky())]), "footer");
    expect(Object.keys(footer!.props as object).sort()).toEqual([
      "children",
      "data-nextly-region",
    ]);
  });
});
