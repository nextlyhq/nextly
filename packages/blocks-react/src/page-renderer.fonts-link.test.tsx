/**
 * The site's font faces from a stylesheet of their own: given where it is
 * served (`fontsStylesheet`), the page links it, named by its bytes, and the
 * site sheet drawn inline carries no `@font-face`. Absent, the faces stay in
 * the inline sheet, as before.
 */
import type {
  AnyBlockDefinition,
  BlockDocument,
  SiteSheetInput,
} from "@nextlyhq/blocks-engine";
import { compileSiteTokenSheet } from "@nextlyhq/blocks-engine";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { box } from "./blocks/box";
import { PageRenderer } from "./page-renderer";
import { createBlockResolver } from "./resolver";

const BLOCKS = createBlockResolver([box as AnyBlockDefinition]);

const BREAKPOINTS = {
  viewport: [{ id: "base", label: "Desktop" }],
  container: [],
};

const DOCUMENT: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [{ id: "b", type: "core/box", version: 1, props: {} }],
} as BlockDocument;

const FONTS = [{ family: "Inter", src: [{ url: "/uploads/inter.woff2" }] }];

/** The fonts stylesheet's name, as the site sheet compiler gives it. */
const FONTS_HASH =
  compileSiteTokenSheet({ fonts: FONTS }).fonts?.contentHash ?? "missing";

function drawn(
  siteStyles: SiteSheetInput,
  fontsStylesheet?: (contentHash: string) => string
): string {
  return renderToStaticMarkup(
    <PageRenderer
      document={DOCUMENT}
      blocks={BLOCKS}
      styleContext={{ breakpoints: BREAKPOINTS }}
      siteStyles={siteStyles}
      {...(fontsStylesheet === undefined ? {} : { fontsStylesheet })}
    />
  );
}

/** Every inline `<style>`'s text. */
const inlineCss = (html: string): string =>
  [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map(match => match[1] ?? "")
    .join("\n");

describe("a page linking the site's fonts", () => {
  it("links their stylesheet by its name, and carries no font face inline", () => {
    const html = drawn(
      { breakpoints: BREAKPOINTS, fonts: FONTS },
      hash => `/_site/fonts.${hash}.css`
    );
    const links = html.match(/<link [^>]*>/g) ?? [];
    expect(links).toHaveLength(1);
    expect(links[0]).toContain('rel="stylesheet"');
    expect(links[0]).toContain(`href="/_site/fonts.${FONTS_HASH}.css"`);
    expect(inlineCss(html)).not.toContain("@font-face");
    // The rest of the site sheet still drawn inline.
    expect(html).toContain("data-nx-site-sheet");
  });

  it("links nothing where the site self-hosts no font", () => {
    const html = drawn(
      { breakpoints: BREAKPOINTS },
      hash => `/_site/fonts.${hash}.css`
    );
    expect(html).not.toContain("<link");
  });

  it("keeps the font faces inline without a stylesheet to link", () => {
    const html = drawn({ breakpoints: BREAKPOINTS, fonts: FONTS });
    expect(html).not.toContain("<link");
    expect(inlineCss(html)).toContain("@font-face");
    expect(inlineCss(html)).toContain("Inter");
  });
});
