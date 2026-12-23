// @vitest-environment jsdom
/**
 * `core/menu` on the page: what it draws for its links, how it follows the
 * pages it links to, which link it marks as the page being read, and what
 * a screen reader is told it is.
 *
 * Drawn through the renderer, as a published page draws it, over a host
 * whose `resolveEntryLinks` answers from a site in memory, so a page renamed
 * or moved between two draws is seen as a visitor would see it. The marks
 * are read off the markup a screen reader reads (`aria-current`) and the
 * part classes the menu's looks hang on.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { within } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { createStandaloneContext, type PageContext } from "../context";
import { drawWithRegions } from "../page-read-stages";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from ".";
import { menu } from "./menu";

const blocks = createBlockResolver([...coreBlocks, menu]);

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

/** A page in the site, as the visitor reads it. */
interface SitePage {
  path: string;
  title: string;
  /** False for a draft, or a page gone: no visitor reads it. */
  readable: boolean;
}

/** A site of pages and posts the host answers links from. */
function site(): Record<string, SitePage> {
  return {
    "pages:home": { path: "/", title: "Home", readable: true },
    "pages:about": { path: "/about", title: "About us", readable: true },
    "pages:blog": { path: "/blog", title: "Blog", readable: true },
    "pages:services": { path: "/services", title: "Services", readable: true },
    "pages:repairs": {
      path: "/services/repairs",
      title: "Repairs",
      readable: true,
    },
    "pages:draft": { path: "/draft", title: "Draft page", readable: false },
    "posts:hello": { path: "/blog/hello", title: "Hello", readable: true },
  };
}

/** A host answering entry links from `pages`, recording each batch asked. */
function host(
  pages: Record<string, SitePage>,
  page: { collection: string; id: string } | null = null
): { ctx: PageContext; asked: string[][] } {
  const asked: string[][] = [];
  const ctx = createStandaloneContext({
    entry: page === null ? null : { id: page.id },
    ...(page === null ? {} : { entryCollection: page.collection }),
    resolveEntryLinks: async refs => {
      asked.push(refs.map(({ collection, id }) => `${collection}:${id}`));
      return refs.map(({ collection, id }) => {
        const found = pages[`${collection}:${id}`];
        return found?.readable === true
          ? { path: found.path, title: found.title }
          : null;
      });
    },
  });
  return { ctx, asked };
}

function menuDocument(
  links: readonly Record<string, unknown>[],
  props: Record<string, unknown> = {}
): BlockDocument {
  return JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "menu",
          type: "core/menu",
          version: 1,
          props: { links, ...props },
        },
      ],
    })
  ) as BlockDocument;
}

const pick = (id: string, extra: Record<string, unknown> = {}) => ({
  id: `link-${id}`,
  entryCollection: "pages",
  entryId: id,
  ...extra,
});

async function drawn(
  document: BlockDocument,
  ctx: PageContext
): Promise<HTMLElement> {
  const html = await renderToHtml(
    <PageRenderer document={document} blocks={blocks} context={ctx} />
  );
  window.document.body.innerHTML = html;
  return window.document.body;
}

afterEach(() => {
  window.document.body.innerHTML = "";
});

describe("core/menu on the published page", () => {
  it("draws nothing for a menu with no links: no landmark, no list", async () => {
    const body = await drawn(menuDocument([]), host(site()).ctx);
    expect(body.querySelector("nav")).toBeNull();
    expect(body.querySelector("ul")).toBeNull();
    expect(body.textContent).toBe("");
  });

  it("draws a navigation landmark holding a list of its links", async () => {
    const body = await drawn(
      menuDocument([pick("home"), { id: "x", label: "Shop", href: "/shop" }]),
      host(site()).ctx
    );
    const nav = within(body).getByRole("navigation", { name: "Menu" });
    const list = within(nav).getByRole("list");
    const links = within(list).getAllByRole("link");
    expect(
      links.map(link => [link.textContent, link.getAttribute("href")])
    ).toEqual([
      ["Home", "/"],
      ["Shop", "/shop"],
    ]);
  });

  it("names a picked page's link by the page's title, and follows a rename", async () => {
    const pages = site();
    const document = menuDocument([pick("about")]);
    expect(
      within(await drawn(document, host(pages).ctx)).getByRole("link")
        .textContent
    ).toBe("About us");
    pages["pages:about"] = { ...pages["pages:about"]!, title: "Who we are" };
    expect(
      within(await drawn(document, host(pages).ctx)).getByRole("link")
        .textContent
    ).toBe("Who we are");
  });

  it("keeps a typed label over the page's title, and goes back to the title when it is cleared", async () => {
    const pages = site();
    const labelled = await drawn(
      menuDocument([pick("about", { label: "Our story" })]),
      host(pages).ctx
    );
    expect(within(labelled).getByRole("link").textContent).toBe("Our story");
    const cleared = await drawn(
      menuDocument([pick("about", { label: "" })]),
      host(pages).ctx
    );
    expect(within(cleared).getByRole("link").textContent).toBe("About us");
  });

  it("links to a picked page's new address once it moves, with no edit to the menu", async () => {
    const pages = site();
    const document = menuDocument([pick("about")]);
    expect(
      within(await drawn(document, host(pages).ctx))
        .getByRole("link")
        .getAttribute("href")
    ).toBe("/about");
    pages["pages:about"] = { ...pages["pages:about"]!, path: "/company" };
    expect(
      within(await drawn(document, host(pages).ctx))
        .getByRole("link")
        .getAttribute("href")
    ).toBe("/company");
  });

  it('opens a link in a new tab with a safe rel when "Open in a new tab" is on', async () => {
    const body = await drawn(
      menuDocument([
        pick("about", { target: "_blank" }),
        { id: "x", label: "Shop", href: "/shop", target: "_self" },
      ]),
      host(site()).ctx
    );
    const [about, shop] = within(body).getAllByRole("link");
    expect(about?.getAttribute("target")).toBe("_blank");
    expect(about?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(shop?.hasAttribute("target")).toBe(false);
    expect(shop?.hasAttribute("rel")).toBe(false);
  });

  it("leaves out the link to a deleted or unpublished page, and the rest of the menu stays", async () => {
    const body = await drawn(
      menuDocument([pick("about"), pick("draft"), pick("gone")]),
      host(site()).ctx
    );
    const links = within(body).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["About us"]);
    expect(body.textContent).not.toContain("Draft page");
  });

  it("leaves out a dropdown whose every sub-link went, and keeps one with a sub-link left", async () => {
    const body = await drawn(
      menuDocument([
        { id: "empty", label: "Archive", children: [pick("draft")] },
        {
          id: "kept",
          label: "More",
          children: [pick("draft"), pick("repairs")],
        },
      ]),
      host(site()).ctx
    );
    expect(body.textContent).not.toContain("Archive");
    // Hidden too: a dropdown's list is shut until its toggle opens it.
    const lists = within(body).getAllByRole("list", { hidden: true });
    // The menu's list, and one dropdown under "More".
    expect(lists).toHaveLength(2);
    expect(body.textContent).toContain("More");
    expect(
      within(body)
        .getAllByRole("link", { hidden: true })
        .map(link => link.textContent)
    ).toEqual(["Repairs"]);
  });

  it("keeps a dropdown's sub-links in its place when its top page goes and it has no label", async () => {
    const body = await drawn(
      menuDocument([
        pick("about"),
        { ...pick("gone"), children: [pick("repairs"), pick("draft")] },
      ]),
      host(site()).ctx
    );
    const nav = within(body).getByRole("navigation");
    // No dropdown is left: each remaining sub-link is a top link.
    expect(within(nav).getAllByRole("list")).toHaveLength(1);
    expect(
      within(nav)
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["About us", "Repairs"]);
  });

  it("draws the whole menu as nothing when every link has gone", async () => {
    const body = await drawn(
      menuDocument([pick("draft"), pick("gone")]),
      host(site()).ctx
    );
    expect(body.querySelector("nav")).toBeNull();
  });

  it("asks for every picked page, and the page being read, in one batch", async () => {
    const { ctx, asked } = host(site(), { collection: "pages", id: "about" });
    await drawn(
      menuDocument([
        pick("home"),
        { ...pick("services"), children: [pick("repairs")] },
        pick("about"),
      ]),
      ctx
    );
    expect(asked).toEqual([
      ["pages:home", "pages:services", "pages:repairs", "pages:about"],
    ]);
  });
});

/**
 * The `aria-current` and part marks of each link, and of a label-only top's
 * toggle and fold, by its words. An arrow toggle draws no words, and its
 * top's link carries the mark.
 */
function marks(body: HTMLElement): Record<string, string> {
  return Object.fromEntries(
    [...body.querySelectorAll("nav a, nav button, nav summary")]
      .filter(element => (element.textContent ?? "") !== "")
      .filter(element => !(element.textContent ?? "").startsWith("More in "))
      .map(element => {
        const classes = element.getAttribute("class") ?? "";
        const look = classes.includes("current-link")
          ? "current"
          : classes.includes("current-area")
            ? "area"
            : "none";
        const current = element.getAttribute("aria-current");
        return [
          element.textContent ?? "",
          current === null ? look : `${look}+${current}`,
        ];
      })
  );
}

describe("core/menu's marks for the page being read", () => {
  it("marks a picked page that is the page being drawn, for sight and screen readers", async () => {
    const body = await drawn(
      menuDocument([pick("home"), pick("about")]),
      host(site(), { collection: "pages", id: "about" }).ctx
    );
    expect(marks(body)).toEqual({ Home: "none", "About us": "current+page" });
  });

  it.each([
    ["its own address", "/about"],
    ["a trailing /", "/about/"],
    ["a query", "/about?ref=menu"],
    ["a # part", "/about#team"],
  ])(
    "marks a typed link to the page's own address, with %s",
    async (_how, href) => {
      const body = await drawn(
        menuDocument([{ id: "typed", label: "About", href }]),
        host(site(), { collection: "pages", id: "about" }).ctx
      );
      expect(marks(body)).toEqual({ About: "current+page" });
    }
  );

  it("marks nothing for a link whose picked page is the one drawn but cannot be read, and draws its typed address instead", async () => {
    const body = await drawn(
      menuDocument([pick("draft", { label: "Shop", href: "/shop" })]),
      host(site(), { collection: "pages", id: "draft" }).ctx
    );
    expect(marks(body)).toEqual({ Shop: "none" });
  });

  it("marks nothing on a page no link leads to", async () => {
    const body = await drawn(
      menuDocument([
        pick("home"),
        { id: "typed", label: "Shop", href: "/shop" },
        { id: "far", label: "Elsewhere", href: "https://example.com/about" },
      ]),
      host(site(), { collection: "pages", id: "about" }).ctx
    );
    expect(marks(body)).toEqual({
      Home: "none",
      Shop: "none",
      Elsewhere: "none",
    });
  });

  it("marks nothing on a page drawn with no entry", async () => {
    const body = await drawn(
      menuDocument([
        pick("about"),
        { id: "t", label: "About", href: "/about" },
      ]),
      host(site()).ctx
    );
    expect(marks(body)).toEqual({ "About us": "none", About: "none" });
  });

  it('gives a link the page sits under the "Current page link" look, without aria-current, on a post\'s page', async () => {
    const body = await drawn(
      menuDocument([
        pick("home"),
        pick("blog"),
        { id: "typed", label: "News", href: "/blog/" },
      ]),
      host(site(), { collection: "posts", id: "hello" }).ctx
    );
    expect(marks(body)).toEqual({ Home: "none", Blog: "area", News: "area" });
  });

  it("never marks the home page's link by its address prefix", async () => {
    const body = await drawn(
      menuDocument([pick("home"), { id: "root", label: "Start", href: "/" }]),
      host(site(), { collection: "pages", id: "about" }).ctx
    );
    expect(marks(body)).toEqual({ Home: "none", Start: "none" });
    // And on the home page itself, it is the current page.
    const home = await drawn(
      menuDocument([pick("home")]),
      host(site(), { collection: "pages", id: "home" }).ctx
    );
    expect(marks(home)).toEqual({ Home: "current+page" });
  });

  it("gives a dropdown's top the Current page link look while one of its sub-links is the page", async () => {
    const pages = site();
    // An address that does not nest under the top's, so only the sub-link
    // being current can mark the top.
    pages["pages:repairs"] = { ...pages["pages:repairs"]!, path: "/repairs" };
    const body = await drawn(
      menuDocument([
        { ...pick("services"), children: [pick("repairs")] },
        { id: "label", label: "Help", children: [pick("about")] },
      ]),
      host(pages, { collection: "pages", id: "repairs" }).ctx
    );
    expect(marks(body)).toEqual({
      Services: "area",
      Repairs: "current+page",
      Help: "none",
      "About us": "none",
    });
    // A label-only top is marked the same way.
    const labelled = await drawn(
      menuDocument([{ id: "label", label: "Help", children: [pick("about")] }]),
      host(pages, { collection: "pages", id: "about" }).ctx
    );
    expect(marks(labelled)).toEqual({
      Help: "area",
      "About us": "current+page",
    });
  });
});

describe("core/menu's name for screen readers", () => {
  const shared = (ctx: PageContext) => ({ context: ctx, blocks });

  async function inParts(
    header: BlockDocument,
    page: BlockDocument,
    ctx: PageContext
  ): Promise<HTMLElement> {
    const html = await renderToHtml(
      <>
        {drawWithRegions({
          regions: [
            {
              region: { area: "header", componentId: "header-component" },
              document: header,
              prepared: null,
            },
          ],
          content: { page: { ...shared(ctx), document: page } },
          shared: shared(ctx),
          siteStyles: undefined,
          definitions: new Map(),
        })}
      </>
    );
    window.document.body.innerHTML = html;
    return window.document.body;
  }

  it('is "Main menu" in the site header and "Menu" on the page', async () => {
    const body = await inParts(
      menuDocument([pick("home")]),
      menuDocument([pick("about")]),
      host(site()).ctx
    );
    const banner = within(body).getByRole("banner");
    expect(
      within(banner).getByRole("navigation", { name: "Main menu" })
    ).toBeTruthy();
    const navigations = within(body).getAllByRole("navigation");
    expect(navigations.map(nav => nav.getAttribute("aria-label"))).toEqual([
      "Main menu",
      "Menu",
    ]);
  });

  it("is the author's own name from Screen reader label, in the header and outside it", async () => {
    const body = await inParts(
      menuDocument([pick("home")], { ariaLabel: "Site sections" }),
      menuDocument([pick("about")], { ariaLabel: "Footer links" }),
      host(site()).ctx
    );
    expect(
      within(body).getByRole("navigation", { name: "Site sections" })
    ).toBeTruthy();
    expect(
      within(body).getByRole("navigation", { name: "Footer links" })
    ).toBeTruthy();
  });
});

describe("core/menu on a host with no batch of entry links", () => {
  it("asks each link's address one by one, and shows a typed label, with no title to fall back on", async () => {
    const asked: string[] = [];
    const ctx = createStandaloneContext({
      resolveEntryPath: async (collection, id) => {
        asked.push(`${collection}:${id}`);
        return id === "about" ? "/about" : null;
      },
    });
    const body = await drawn(
      menuDocument([
        pick("about", { label: "About" }),
        // No title to name it by: a link with no name is left out.
        pick("about"),
      ]),
      ctx
    );
    expect(asked).toEqual(["pages:about"]);
    expect(
      within(body)
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["About"]);
  });
});
