/**
 * The page route's `fontsStylesheet` option: a published page links the
 * site's fonts from their own stylesheet, named by its bytes, and its inline
 * site sheet carries no `@font-face`; a page that shows drafts keeps them
 * inline, since the stylesheet serves the published fonts. The same bytes
 * and name `siteFontsSheet` gives the stylesheet's route.
 */
import { DOCUMENT_FORMAT_VERSION } from "@nextlyhq/blocks-engine";
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import type { ContentRouteConfig, RenderContext } from "nextly/runtime";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const handed: ContentRouteConfig<ReactElement>[] = [];

vi.mock("nextly/runtime", async importOriginal => {
  const actual = await importOriginal<typeof import("nextly/runtime")>();
  return {
    ...actual,
    createContentRoute: (config: ContentRouteConfig<ReactElement>) => {
      handed.push(config);
      return actual.createContentRoute(config);
    },
    readPublicSiteSettings: async () => {
      throw new Error("no site settings");
    },
    isDraftModeRequest: async () => false,
  };
});

const { createBlocksPage, siteFontsSheet } = await import("./next");
const { coreBlocks } = await import("./blocks");
const { createBlockResolver } = await import("./resolver");

const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [{ id: "h", type: "core/heading", version: 1, props: { text: "Hi" } }],
};

const ENTRY = { id: "p1", slug: "home", content: PAGE };
const CONTEXT: RenderContext = { collection: "pages", slug: "home" };

const FONTS = [{ family: "Inter", src: [{ url: "/uploads/inter.woff2" }] }];

function reader() {
  return {
    find: vi.fn(async () => ({ items: [ENTRY], meta: {} })),
    findByID: vi.fn(async () => null),
    findSingle: vi.fn(async () => null),
    media: { findByID: vi.fn(async () => null) },
  };
}

const CONFIG = {
  collections: ["pages"],
  field: "content",
  blocks: createBlockResolver(coreBlocks),
  siteStyles: { fonts: FONTS },
};

async function html(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

async function drawn(
  options: Record<string, unknown>,
  entry: Record<string, unknown> = { ...ENTRY }
): Promise<string> {
  createBlocksPage({ ...CONFIG, nextly: reader() as never, ...options });
  return await html(await handed[0]!.render(entry as never, CONTEXT));
}

/** Every inline `<style>`'s text. */
const inlineCss = (markup: string): string =>
  [...markup.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map(match => match[1] ?? "")
    .join("\n");

beforeEach(() => {
  handed.length = 0;
});

describe("the page route's fontsStylesheet option", () => {
  it("links the site's fonts by the name their route serves them under", async () => {
    const sheet = await siteFontsSheet({
      ...CONFIG,
      nextly: reader() as never,
    });
    expect(sheet.css).toContain("@font-face");
    const markup = await drawn({
      fontsStylesheet: (hash: string) => `/_site/fonts.${hash}.css`,
    });
    expect(markup).toContain(`href="/_site/fonts.${sheet.contentHash}.css"`);
    expect(inlineCss(markup)).not.toContain("@font-face");
  });

  it("keeps the fonts inline on a page not yet published", async () => {
    const markup = await drawn(
      { fontsStylesheet: (hash: string) => `/_site/fonts.${hash}.css` },
      { ...ENTRY, status: "draft" }
    );
    expect(markup).not.toContain("/_site/fonts.");
    expect(inlineCss(markup)).toContain("@font-face");
  });

  it("keeps the fonts inline without the option", async () => {
    const markup = await drawn({});
    expect(markup).not.toContain("/_site/fonts.");
    expect(inlineCss(markup)).toContain("@font-face");
  });
});
