// @vitest-environment jsdom
/**
 * `core/menu` with no links, where an author is looking and where a visitor
 * is: the canvas gets an empty box to draw the editor's question and its
 * empty state over, and the published page still gets nothing at all.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from ".";
import { menu } from "./menu";
import { menuLabelProp, menuLinkOfLabelProp } from "./menu-links";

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

function menuDocument(
  links: readonly Record<string, unknown>[]
): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [{ id: "menu", type: "core/menu", version: 1, props: { links } }],
  } as BlockDocument;
}

/** A site whose every picked page is gone. */
const goneSite = {
  resolveEntryLinks: async (refs: readonly unknown[]) => refs.map(() => null),
};

async function drawn(
  document: BlockDocument,
  diagnostics: boolean
): Promise<HTMLElement> {
  window.document.body.innerHTML = await html(
    <PageRenderer
      document={document}
      blocks={blocks}
      // As the editor's canvas draws: every block addressed by its node.
      nodeAttribute={diagnostics}
      context={createStandaloneContext({
        ...goneSite,
        ...(diagnostics ? { diagnostics: true } : {}),
      })}
    />
  );
  return window.document.body;
}

afterEach(() => {
  window.document.body.innerHTML = "";
});

describe("core/menu with no links", () => {
  it("is offered in the Add panel by every word an author looks for it under", () => {
    expect(coreBlocks).toContain(menu);
    expect(menu.editor?.label).toBe("Menu");
    expect(menu.editor?.keywords).toEqual(
      expect.arrayContaining(["menu", "nav", "navigation", "links", "header"])
    );
  });

  it("draws an empty box on the canvas, so the editor has a place to ask and to say it is empty", async () => {
    const body = await drawn(menuDocument([]), true);
    const box = body.querySelector("[data-nx-menu-empty]");
    expect(box).not.toBeNull();
    // Empty because it holds no links.
    expect(box?.getAttribute("data-nx-menu-empty")).toBe("none");
    expect(box?.tagName).toBe("NAV");
    // The editor finds the box by the node it draws.
    expect(box?.getAttribute("data-nx-node")).toBe("menu");
    // No link and no sample words: what it says is the editor's to draw.
    expect(box?.querySelector("a, li")).toBeNull();
    expect(box?.textContent).toBe("");
    // A box an author can see and click, before any rule reaches it.
    expect((box as HTMLElement).style.minBlockSize).not.toBe("");
  });

  it("draws the same box on the canvas when every picked page has gone", async () => {
    const body = await drawn(
      menuDocument([{ id: "a", entryCollection: "pages", entryId: "gone" }]),
      true
    );
    // Empty because its links are left out of the page, not for want of any.
    expect(
      body
        .querySelector("[data-nx-menu-empty]")
        ?.getAttribute("data-nx-menu-empty")
    ).toBe("hidden");
  });

  it("draws nothing on the published page: no landmark, no box", async () => {
    for (const links of [
      [],
      [{ id: "a", entryCollection: "pages", entryId: "gone" }],
    ]) {
      const body = await drawn(menuDocument(links), false);
      expect(body.querySelector("nav")).toBeNull();
      expect(body.querySelector("[data-nx-menu-empty]")).toBeNull();
      expect(body.textContent).toBe("");
    }
  });

  it("still declares that it draws nothing while it holds no links, so its rules stay out of the stylesheet", () => {
    expect(menu.rendersNothing?.({ links: [] })).toBe(true);
    expect(
      menu.rendersNothing?.({ links: [{ id: "a", label: "A", href: "/a" }] })
    ).toBe(false);
  });

  it("draws a picked page the editor knows no address for by its title, at the placeholder the canvas gives it", async () => {
    window.document.body.innerHTML = await html(
      <PageRenderer
        document={menuDocument([
          { id: "a", entryCollection: "landing", entryId: "l1" },
        ])}
        blocks={blocks}
        context={createStandaloneContext({
          diagnostics: true,
          resolveEntryLinks: async refs =>
            refs.map(() => ({ path: "#", title: "Offer" })),
        })}
      />
    );
    const link = window.document.body.querySelector("nav a");
    expect(link?.textContent).toBe("Offer");
    expect(link?.getAttribute("href")).toBe("#");
  });

  it("offers a shadow, as every block with a box does", () => {
    expect(menu.supports?.shadow).toBe(true);
  });
});

describe("core/menu's links where an author is looking", () => {
  /** A site whose every picked page is there, titled by its id. */
  const liveSite = {
    resolveEntryLinks: async (refs: readonly { id: string }[]) =>
      refs.map(ref => ({ path: `/${ref.id}`, title: ref.id })),
  };

  async function drawnLinks(nodeAttribute: boolean): Promise<string> {
    return html(
      <PageRenderer
        document={menuDocument([
          { id: "home", label: "Home", href: "/" },
          {
            id: "services",
            label: "Services",
            href: "/services",
            children: [{ id: "repairs", label: "Repairs", href: "/repairs" }],
          },
          // A top with no link of its own: its label opens its dropdown.
          {
            id: "more",
            label: "More",
            children: [{ id: "parts", label: "Parts", href: "/parts" }],
          },
        ])}
        blocks={blocks}
        nodeAttribute={nodeAttribute}
        context={createStandaloneContext({ ...liveSite, diagnostics: true })}
      />
    );
  }

  it("names each link's label by its link on the canvas, so the editor can open its row and edit it in place", async () => {
    window.document.body.innerHTML = await drawnLinks(true);
    const named = (id: string) =>
      window.document.body.querySelector(
        `[data-nx-prop="${menuLabelProp(id)}"]`
      );
    expect(named("home")?.tagName).toBe("A");
    expect(named("home")?.textContent).toBe("Home");
    expect(named("services")?.tagName).toBe("A");
    expect(named("repairs")?.textContent).toBe("Repairs");
    // A label-only top's words, inside the button that opens its dropdown,
    // and inside the fold the phone menu shows in its place.
    const more = [
      ...window.document.body.querySelectorAll(
        `[data-nx-prop="${menuLabelProp("more")}"]`
      ),
    ];
    expect(more.map(each => each.textContent)).toEqual(["More", "More"]);
    expect(more[0]?.closest("button")).not.toBeNull();
    expect(more[1]?.closest("summary")).not.toBeNull();
    // Each inside the Menu's own node.
    expect(
      named("home")?.closest("[data-nx-node]")?.getAttribute("data-nx-node")
    ).toBe("menu");
  });

  it("writes none of it where no addresses are asked for, as on the published page", async () => {
    const published = await drawnLinks(false);
    expect(published).not.toContain("data-nx-prop");
    expect(published).not.toContain(menuLabelProp(""));
    // The label-only top's words sit in the button as before, unwrapped.
    window.document.body.innerHTML = published;
    const toggle = window.document.body.querySelector(
      "[data-nx-menu-toggle]:not([aria-label])"
    );
    expect(toggle?.firstChild?.nodeType).toBe(3);
    const summaries = [
      ...window.document.body.querySelectorAll("[data-nx-menu-fold] summary"),
    ].map(summary => summary.innerHTML);
    expect(summaries).toEqual(["More in Services", "More"]);
  });

  it("starts closed on the published page: nothing open, nothing to open it", async () => {
    window.document.body.innerHTML = await drawnLinks(false);
    const body = window.document.body;
    expect(body.querySelector("details[open]")).toBeNull();
    for (const popover of body.querySelectorAll("[popover]")) {
      expect(popover.getAttribute("popover")).toBe("auto");
    }
    // No element carries a state of its own: the rules' `:popover-open`
    // is the browser's, set only when a visitor opens one.
    for (const element of body.querySelectorAll("*")) {
      for (const name of element.getAttributeNames()) {
        expect(name).not.toMatch(/open|preview|expanded/);
      }
    }
  });
});

describe("a link's label name", () => {
  it("gives back the link id it was made from, whatever characters the id holds", () => {
    for (const id of [
      "home",
      "2",
      "2.0",
      "2-1",
      "links#3",
      "a b",
      "é/ü",
      "#",
      "",
    ]) {
      expect(menuLinkOfLabelProp(menuLabelProp(id))).toBe(id);
    }
  });

  it("names no link for any other value's name", () => {
    for (const name of ["links", "items.2", "text", "label", "linksx#1"]) {
      expect(menuLinkOfLabelProp(name)).toBeUndefined();
    }
  });
});
