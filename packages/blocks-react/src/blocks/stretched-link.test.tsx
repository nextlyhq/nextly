// @vitest-environment jsdom
/**
 * A linked Box, Card or Column, drawn on a published page: it keeps its own
 * tag and holds one real link, first inside it, whose clickable area the
 * page's stylesheet stretches over the whole container. The link is named,
 * for screen readers, by the Screen reader label, else the first heading
 * inside, else the linked entry's title, else the address itself.
 *
 * Rendered through the page renderer, so a heading's words, an entry's
 * address and the hoisted stylesheet arrive the way a visitor's page gets
 * them.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  createStandaloneContext,
  type BlocksFieldShapes,
  type PageContext,
} from "../context";
import { PageRenderer, type PageRendererProps } from "../page-renderer";
import { pageBindingRun } from "../prepare-document";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from "./index";
import {
  headingReadingOf,
  STRETCHED_LINK_CSS,
  stretchedLinkName,
} from "./stretched-link";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

const node = (
  id: string,
  type: string,
  props: Record<string, unknown>,
  children: BlockNode[] = []
): BlockNode => ({
  id,
  type,
  version: 1,
  props,
  ...(children.length === 0 ? {} : { slots: { children } }),
});

const heading = (id: string, text: string, extra = {}): BlockNode =>
  node(id, "core/heading", { text, level: "h3", ...extra });
const words = (id: string, text: string): BlockNode =>
  node(id, "core/text", { text });
const button = (id: string, label: string, href: string): BlockNode =>
  node(id, "core/button", { label, href });

/** The page's markup, finished, without React's streaming scripts. */
async function markup(
  nodes: BlockNode[],
  context: PageContext = createStandaloneContext({}),
  drawn: Partial<PageRendererProps> = {}
): Promise<string> {
  const document: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes,
  };
  const stream = await renderToReadableStream(
    <PageRenderer
      document={document}
      blocks={blocks}
      context={context}
      {...drawn}
    />
  );
  // Every block in place, as a visitor's finished page holds it.
  await stream.allReady;
  const html = await new Response(stream).text();
  return html.replace(/<script>[\s\S]*?<\/script>/g, "");
}

/** The page parsed, for asking what sits inside what. */
async function page(
  nodes: BlockNode[],
  context?: PageContext,
  drawn?: Partial<PageRendererProps>
): Promise<Document> {
  const html = await markup(nodes, context, drawn);
  return new DOMParser().parseFromString(html, "text/html");
}

/** The element a node is drawn as, by the type class every block wears. */
function rootOf(doc: Document, type: string): Element {
  const found = doc.querySelector(`.nx-bt-core--${type}`);
  if (found === null) throw new Error(`no ${type} drawn`);
  return found;
}

/** The links a container holds as its own, not those of blocks inside it. */
function ownLinks(root: Element): Element[] {
  return [...root.children].filter(child =>
    child.matches("a[data-nx-stretched-link]")
  );
}

describe("a linked container keeps its tag and holds one stretched link", () => {
  it.each([
    ["box", { as: "div" }, "DIV"],
    ["card", { as: "article" }, "ARTICLE"],
    ["column", { as: "div" }, "DIV"],
  ] as const)(
    "draws a linked %s as its own tag, its link first inside",
    async (type, props, tag) => {
      const container = node("c", `core/${type}`, { ...props, link: "/go" }, [
        heading("h", "Pricing plans"),
        words("t", "Simple monthly plans."),
      ]);
      const doc = await page(
        type === "column"
          ? [node("row", "core/columns", {}, [container])]
          : [container]
      );
      const root = rootOf(doc, type);
      expect(root.tagName).toBe(tag);
      expect(root.hasAttribute("data-nx-linked")).toBe(true);
      // One link of its own, first, holding no block: only its name.
      expect(ownLinks(root)).toHaveLength(1);
      const link = root.firstElementChild;
      expect(link?.matches("a[data-nx-stretched-link]")).toBe(true);
      expect(link?.getAttribute("href")).toBe("/go");
      expect(link?.textContent).toBe("Pricing plans");
      expect(link?.querySelector(".nx-bt-core--heading")).toBeNull();
      // The blocks inside are the container's, not the link's.
      expect(root.querySelector(":scope > h3")?.textContent).toBe(
        "Pricing plans"
      );
    }
  );

  it("follows an entry link to the entry's address", async () => {
    const doc = await page(
      [
        node(
          "k",
          "core/card",
          { as: "article", entryCollection: "pages", entryId: "p-1" },
          [heading("h", "Pricing plans")]
        ),
      ],
      createStandaloneContext({
        resolveEntryPath: async (collection, id) =>
          collection === "pages" && id === "p-1" ? "/pricing" : null,
      })
    );
    const root = rootOf(doc, "card");
    expect(root.tagName).toBe("ARTICLE");
    expect(ownLinks(root).map(link => link.getAttribute("href"))).toEqual([
      "/pricing",
    ]);
  });

  it("keeps a new tab and its relationship on the link", async () => {
    const doc = await page([
      node(
        "k",
        "core/card",
        { link: "https://example.com", target: "_blank", rel: "sponsored" },
        [heading("h", "Elsewhere")]
      ),
    ]);
    const [link] = ownLinks(rootOf(doc, "card"));
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("sponsored noopener noreferrer");
  });

  it("draws no link, and no stretch, for a destination the renderer refuses", async () => {
    const doc = await page([
      node("k", "core/card", { as: "article", link: "javascript:alert(1)" }, [
        words("t", "Nowhere"),
      ]),
    ]);
    const root = rootOf(doc, "card");
    expect(root.tagName).toBe("ARTICLE");
    expect(root.hasAttribute("data-nx-linked")).toBe(false);
    expect(root.querySelector("a")).toBeNull();
  });
});

describe("what sits inside keeps its own destination", () => {
  it("draws a Button inside a linked Card as its own link, beside the card's", async () => {
    const doc = await page([
      node("k", "core/card", { link: "/pricing" }, [
        heading("h", "Pricing plans"),
        button("b", "Start free trial", "/signup"),
      ]),
    ]);
    const root = rootOf(doc, "card");
    const hrefs = [...root.querySelectorAll("a")].map(a =>
      a.getAttribute("href")
    );
    expect(hrefs).toEqual(["/pricing", "/signup"]);
    // No link sits inside another.
    expect(doc.querySelector("a a")).toBeNull();
  });

  it("draws a linked Box inside a linked Card with each its own link", async () => {
    const doc = await page([
      node("k", "core/card", { link: "/outer" }, [
        heading("h", "Outer"),
        node("b", "core/box", { link: "/inner" }, [heading("i", "Inner")]),
      ]),
    ]);
    const outer = rootOf(doc, "card");
    const inner = rootOf(doc, "box");
    expect(ownLinks(outer).map(a => a.getAttribute("href"))).toEqual([
      "/outer",
    ]);
    expect(
      ownLinks(inner).map(a => [a.getAttribute("href"), a.textContent])
    ).toEqual([["/inner", "Inner"]]);
    expect(doc.querySelector("a a")).toBeNull();
  });
});

describe("the link's name", () => {
  it("is the Screen reader label where it is set", async () => {
    const doc = await page([
      node("k", "core/card", { link: "/go", linkLabel: " See our plans " }, [
        heading("h", "Pricing plans"),
      ]),
    ]);
    expect(ownLinks(rootOf(doc, "card"))[0]?.textContent).toBe("See our plans");
  });

  it("is the first heading inside, however deep, in page order", async () => {
    const doc = await page([
      node("k", "core/card", { link: "/go" }, [
        words("t", "Intro words"),
        node("b", "core/box", {}, [heading("h1", "First heading")]),
        heading("h2", "Second heading"),
      ]),
    ]);
    expect(ownLinks(rootOf(doc, "card"))[0]?.textContent).toBe("First heading");
  });

  it("is not a heading a Collection list inside holds, which it draws per entry", async () => {
    const doc = await page([
      node("k", "core/card", { link: "/blog" }, [
        node("list", "core/collection-loop", { collection: "posts" }, [
          heading("item", "Template title"),
        ]),
        heading("h", "Latest posts"),
      ]),
    ]);
    expect(ownLinks(rootOf(doc, "card"))[0]?.textContent).toBe("Latest posts");
  });

  it("is the linked entry's title where the container has no heading", async () => {
    const asked: string[] = [];
    const doc = await page(
      [
        node("k", "core/card", { entryCollection: "pages", entryId: "p-1" }, [
          words("t", "No heading here"),
        ]),
      ],
      createStandaloneContext({
        resolveEntryPath: async () => "/pricing",
        resolveEntryLinks: async refs => {
          asked.push(...refs.map(ref => `${ref.collection}/${ref.id}`));
          return refs.map(() => ({ path: "/pricing", title: "Our pricing" }));
        },
      })
    );
    const [link] = ownLinks(rootOf(doc, "card"));
    expect(link?.getAttribute("href")).toBe("/pricing");
    expect(link?.textContent).toBe("Our pricing");
    expect(asked).toEqual(["pages/p-1"]);
  });

  it("reads no title where a heading already names the link", async () => {
    let titles = 0;
    await page(
      [
        node("k", "core/card", { entryCollection: "pages", entryId: "p-1" }, [
          heading("h", "Pricing plans"),
        ]),
      ],
      createStandaloneContext({
        resolveEntryPath: async () => "/pricing",
        resolveEntryLinks: async refs => {
          titles += 1;
          return refs.map(() => ({ path: "/pricing", title: "Our pricing" }));
        },
      })
    );
    expect(titles).toBe(0);
  });

  it("is the address itself with no label, heading or title", async () => {
    const doc = await page([
      node("b", "core/box", { link: "/pricing" }, [words("t", "Some words")]),
    ]);
    expect(ownLinks(rootOf(doc, "box"))[0]?.textContent).toBe("/pricing");
  });

  it("is the words a Collection list fills into the heading, per entry", async () => {
    const titleOf = (id: string) => `Post ${id}`;
    const fieldShapes: BlocksFieldShapes = {
      fieldsOf: ref =>
        "collection" in ref && ref.collection === "posts"
          ? [{ name: "title", type: "text" }]
          : undefined,
    };
    const html = await markup(
      [
        node(
          "list",
          "core/collection-loop",
          { collection: "posts", limit: 2 },
          [
            node("k", "core/card", { link: "/blog" }, [
              {
                ...heading("h", "Template title"),
                bindings: { text: { $bind: "title", source: "item" } },
              },
            ]),
          ]
        ),
      ],
      createStandaloneContext({
        data: {
          find: () =>
            Promise.resolve({
              items: [
                { id: "1", title: titleOf("1") },
                { id: "2", title: titleOf("2") },
              ],
              total: 2,
            }),
        },
        fieldShapes,
        // The list items' binding pass, as the published route hands it.
        itemBindingRun: pageBindingRun({ fieldShapes }, undefined, blocks),
      }),
      { bindings: { fieldShapes } }
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const names = [...doc.querySelectorAll("a[data-nx-stretched-link]")].map(
      link => link.textContent
    );
    expect(names).toEqual(["Post 1", "Post 2"]);
  });

  it("names nothing by a heading an entry fills where the render has no pass to fill it", () => {
    const card = node("k", "core/card", { link: "/blog" }, [
      {
        ...heading("h", "Template title"),
        bindings: { text: { $bind: "title", source: "item" } },
      },
    ]);
    expect(
      stretchedLinkName({
        node: card,
        label: "",
        title: undefined,
        address: "/blog",
        // An entry being drawn, with no item binding pass on the context.
        reading: headingReadingOf(
          createStandaloneContext({ item: { id: "1", title: "Post 1" } })
        ),
      })
    ).toBe("/blog");
  });

  it("passes over a heading the entry's conditions hide, for the next one shown", () => {
    const fieldShapes: BlocksFieldShapes = {
      fieldsOf: ref =>
        "collection" in ref && ref.collection === "posts"
          ? [{ name: "featured", type: "checkbox" }]
          : undefined,
    };
    const card = node("k", "core/card", { link: "/blog" }, [
      {
        ...heading("pill", "Featured"),
        visibility: { conditions: [[{ field: "featured", op: "is_true" }]] },
      },
      heading("h", "A post"),
    ]);
    // The card as a list draws it for one entry: the entry, where it comes
    // from and its fields, which its blocks' conditions are judged by.
    const nameFor = (featured: boolean) =>
      stretchedLinkName({
        node: card,
        label: "",
        title: undefined,
        address: "/blog",
        reading: headingReadingOf(
          createStandaloneContext({
            item: { id: "1", featured },
            itemSource: "posts",
            fieldShapes,
          })
        ),
      });
    expect(nameFor(true)).toBe("Featured");
    expect(nameFor(false)).toBe("A post");
  });

  it("reads no title inside a Collection list's entry, where each would be a read of its own", async () => {
    let titles = 0;
    await page(
      [
        node(
          "list",
          "core/collection-loop",
          { collection: "posts", limit: 2 },
          [node("k", "core/card", { entryCollection: "pages", entryId: "p-1" })]
        ),
      ],
      createStandaloneContext({
        data: {
          find: () =>
            Promise.resolve({ items: [{ id: "1" }, { id: "2" }], total: 2 }),
        },
        resolveEntryPath: async () => "/pricing",
        resolveEntryLinks: async refs => {
          titles += 1;
          return refs.map(() => ({ path: "/pricing", title: "Our pricing" }));
        },
      })
    );
    expect(titles).toBe(0);
  });
});

describe("on the editor's canvas", () => {
  it("draws the container with no link, so a click selects", async () => {
    const doc = await page(
      [
        node("k", "core/card", { as: "article", link: "/go" }, [
          heading("h", "Pricing plans"),
        ]),
      ],
      createStandaloneContext({ diagnostics: true, canvas: true }),
      { nodeAttribute: true }
    );
    const root = rootOf(doc, "card");
    expect(root.tagName).toBe("ARTICLE");
    expect(root.hasAttribute("data-nx-linked")).toBe(false);
    expect(root.querySelector("a")).toBeNull();
  });

  it("still reads an entry link there, as the published page does, for the read count", async () => {
    const asked: string[] = [];
    await page(
      [node("k", "core/card", { entryCollection: "pages", entryId: "p-1" })],
      createStandaloneContext({
        diagnostics: true,
        canvas: true,
        resolveEntryPath: async (collection, id) => {
          asked.push(`${collection}/${id}`);
          return "/pricing";
        },
      }),
      { nodeAttribute: true }
    );
    expect(asked).toEqual(["pages/p-1"]);
  });

  it("draws the link in a preview of a working draft, which is not the canvas", async () => {
    const doc = await page(
      [node("k", "core/card", { link: "/go" }, [heading("h", "Plans")])],
      createStandaloneContext({ diagnostics: true })
    );
    expect(ownLinks(rootOf(doc, "card"))).toHaveLength(1);
  });
});

describe("the stretched area", () => {
  it("is drawn by one stylesheet the page carries once", async () => {
    const html = await markup([
      node("a", "core/box", { link: "/a" }, [heading("h1", "A")]),
      node("b", "core/card", { link: "/b" }, [heading("h2", "B")]),
    ]);
    const sheets = html.match(/<style[^>]*data-href="nx-stretched-link"/g);
    expect(sheets).toHaveLength(1);
    // The link fills the container out of the flow, beneath its blocks, and
    // its focus ring is drawn round the whole container, over them.
    expect(html).toContain(
      "[data-nx-stretched-link]{position:absolute;inset:0;z-index:-2147483647;"
    );
    expect(html).toMatch(/\[data-nx-linked\]\{isolation:isolate\}/);
    expect(html).toMatch(/\[data-nx-stretched-link\]:focus-visible\{outline:/);
    expect(html).toMatch(
      /:has\(>\[data-nx-stretched-link\]:focus-visible\)::after\{/
    );
  });

  it("lets a press through the container, and gives it back after to what keeps its own", () => {
    // Every rule here weighs nothing, so the later one wins: an inner linked
    // box is inside one container and is one itself, and a button is inside
    // both. Pressed for real in `e2e/tests/stretched-link-layers.spec.ts`.
    const at = (rule: string): number => {
      const found = STRETCHED_LINK_CSS.indexOf(rule);
      expect(found, rule).toBeGreaterThan(-1);
      return found;
    };
    const container = at(":where([data-nx-linked]){pointer-events:none}");
    const scrolling = at(
      ":where([data-nx-linked] .nx-pb-scrolls:not([data-nx-linked])){pointer-events:auto}"
    );
    const controls = at(":where([data-nx-linked] :is(a[href],button,");
    const popovers = at(
      ":where([data-nx-linked] :is([popover],dialog)){pointer-events:auto}"
    );
    expect(scrolling).toBeGreaterThan(container);
    expect(controls).toBeGreaterThan(container);
    expect(popovers).toBeGreaterThan(container);
  });

  it.each([
    ["the page's styles", "styleContext"],
    ["the site's styles", "siteStyles"],
  ] as const)(
    "marks a block that scrolls by the look a host states in %s",
    async (_where, prop) => {
      const stated = {
        breakpoints: { viewport: [], container: [] },
        blockBases: { "core/text": { base: { base: { overflow: "auto" } } } },
      };
      const doc = await page(
        [node("c", "core/box", { link: "/go" }, [words("t", "Long terms.")])],
        undefined,
        { [prop]: stated }
      );
      expect(rootOf(doc, "text").classList).toContain("nx-pb-scrolls");
      expect(rootOf(doc, "box").classList).not.toContain("nx-pb-scrolls");
    }
  );
});
