// @vitest-environment jsdom

/**
 * The site's fonts on the canvas stay loaded while its styles change.
 *
 * A browser sets up every `@font-face` of a style element again when any of
 * its text changes, drawing the words in a fallback font until each file is
 * back. The canvas's site sheet changes with every shared style saved, so the
 * faces are written apart from it. What a browser does is measured in one;
 * what is held here is the element the faces are in.
 *
 * @module canvas/canvas-site-fonts.test
 */
import { cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import { Canvas } from "./canvas";

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
  clearBlocks();
});

type SiteStyles = ComponentProps<typeof Canvas>["siteStyles"];

const BREAKPOINTS = {
  viewport: [{ id: "base", label: "Desktop" }],
  container: [],
};

const page = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "h",
      type: "core/heading",
      version: 1,
      props: { text: "Hello" },
      classes: ["lead"],
    },
  ],
} as unknown as BlockDocument;

const face = (family: string) => ({
  family,
  src: [{ url: `/fonts/${family}.woff2`, format: "woff2" }],
});

/** The site's styles, with one shared style at this size. */
const site = (fontSize: string, families = ["Brand"]): SiteStyles =>
  ({
    breakpoints: BREAKPOINTS,
    fonts: families.map(face),
    classes: [
      {
        id: "lead",
        slug: "lead",
        orderIndex: 0,
        styles: { base: { base: { fontSize } } },
      },
    ],
  }) as unknown as SiteStyles;

/** The style elements under the canvas that declare a font face. */
const faceSheets = (): HTMLStyleElement[] =>
  [...document.querySelectorAll("style")].filter(sheet =>
    sheet.textContent?.includes("@font-face")
  );

const drawn = (siteStyles: SiteStyles) => (
  <Canvas
    document={page}
    siteStyles={siteStyles}
    render={{ styleContext: { breakpoints: BREAKPOINTS } } as never}
  />
);

describe("the site's fonts on the canvas", () => {
  it("are not written again when a shared style changes", () => {
    const { rerender } = render(drawn(site("20px")));
    const [before] = faceSheets();
    expect(before?.textContent).toContain('font-family:"Brand"');
    const written = before?.firstChild;

    rerender(drawn(site("31px")));

    // The premise: the style did change on the page.
    expect(document.body.innerHTML).toContain("31px");
    const after = faceSheets();
    expect(after).toHaveLength(1);
    // The same element, holding the same text it was given the first time.
    expect(after[0]).toBe(before);
    expect(after[0]?.firstChild).toBe(written);
    expect(after[0]?.textContent).not.toContain("31px");
  });

  it("are written again when the fonts themselves change", () => {
    const { rerender } = render(drawn(site("20px")));
    rerender(drawn(site("20px", ["Brand", "Display"])));
    const css = faceSheets()
      .map(sheet => sheet.textContent)
      .join("");
    expect(css.match(/@font-face/g)).toHaveLength(2);
    expect(css).toContain('font-family:"Display"');
  });

  it("are written once for a page drawn inside a header and footer", () => {
    render(
      <Canvas
        document={page}
        siteStyles={site("20px")}
        render={{ styleContext: { breakpoints: BREAKPOINTS } } as never}
        regions={
          [
            { area: "header", document: page },
            { area: "footer", document: page },
          ] as never
        }
      />
    );
    expect(faceSheets()).toHaveLength(1);
  });

  it("write nothing for a site with none", () => {
    render(drawn(site("20px", [])));
    expect(faceSheets()).toEqual([]);
    expect(document.querySelector("[data-nx-site-fonts]")).toBeNull();
  });
});
