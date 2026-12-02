// @vitest-environment jsdom

/**
 * The page being edited marked in a Menu on the canvas, as the published page
 * marks it: in the site header shared by two pages, each page's own link is
 * the current one, and still while the header is edited in place on that
 * page.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { createStandaloneContext } from "@nextlyhq/blocks-react";
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { Canvas } from "./canvas";
import type { CanvasProps } from "./canvas-props";
import type { CanvasRegion } from "./canvas-regions";

afterEach(cleanup);

beforeAll(async () => {
  const { menu, paragraph } = await import("@nextlyhq/blocks-react/blocks");
  registerBlocks([menu, paragraph] as never, {
    source: "canvas-menu-marks-test",
  });
});

afterAll(clearBlocks);

/** The site's pages, by id: where each is, and its title. */
const PAGES: Record<string, { path: string; title: string }> = {
  home: { path: "/", title: "Home" },
  about: { path: "/about", title: "About" },
};

/** The site header both pages share: a Menu linking to each page. */
const header: BlockDocument = {
  formatVersion: 1,
  kind: "component",
  nodes: [
    {
      id: "nav",
      type: "core/menu",
      version: 1,
      props: {
        links: ["home", "about"].map(id => ({
          id,
          label: "",
          entryCollection: "pages",
          entryId: id,
        })),
      },
    },
  ],
} as BlockDocument;

const regions: CanvasRegion[] = [
  {
    area: "header",
    document: header,
    label: "Site header, from the Main header & footer",
    badge: "Site header · Main",
    name: "Site header",
  },
];

const body: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [{ id: "p", type: "core/text", version: 1, props: { text: "Body" } }],
} as BlockDocument;

const sheet = { breakpoints: { viewport: [], container: [] } };

/** The canvas drawing the page `id`, as the editor draws a page of the site. */
async function canvasFor(id: string, more: Partial<CanvasProps> = {}) {
  const context = createStandaloneContext({
    diagnostics: true,
    entry: { id },
    entryCollection: "pages",
    resolveEntryLinks: async (
      refs: readonly { collection: string; id: string }[]
    ) => refs.map(ref => PAGES[ref.id] ?? null),
  } as never);
  await act(async () => {
    render(
      <Canvas
        document={body}
        siteStyles={sheet as never}
        regions={regions}
        render={{ styleContext: sheet, context } as never}
        {...more}
      />
    );
  });
}

/** The link marked as the page being read, by its words. */
async function current(): Promise<string[]> {
  // The Menu reads its pages before it draws: let the reads answer.
  for (
    let tries = 0;
    tries < 20 && document.querySelector("nav a") === null;
    tries++
  ) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
  }
  return [...document.querySelectorAll('nav a[aria-current="page"]')].map(
    link => link.textContent ?? ""
  );
}

describe("the page being edited, in the site header's Menu", () => {
  it("marks each page's own link on the two pages that share the header", async () => {
    await canvasFor("about");
    expect(await current()).toEqual(["About"]);
    cleanup();
    await canvasFor("home");
    expect(await current()).toEqual(["Home"]);
  });

  it("marks it while the header is edited in place on that page", async () => {
    for (const id of ["about", "home"]) {
      await canvasFor(id, {
        editingRegion: { area: "header", document: header },
      });
      expect(await current()).toEqual([PAGES[id]?.title]);
      cleanup();
    }
  });
});
