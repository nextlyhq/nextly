// @vitest-environment jsdom
/**
 * A Menu's dropdowns, as the published page draws them.
 *
 * The markup is the whole mechanism: there is no script, so what the browser
 * does with a click, a key or a click outside rests on the attributes read
 * here. Each dropdown is a `popover="auto"` list right after the button that
 * names it (`popovertarget`), with a `<details>` fold between them for a
 * browser with no popover. The browser half (what opens, what closes, where
 * focus goes, in each engine, with JavaScript off) is
 * `e2e/tests/menu-dropdowns.spec.ts`.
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
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from ".";
import { menu } from "./menu";
import { menuStemOf } from "./menu-dropdown";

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

/** Typed links only, so no host read is needed. */
const SERVICES = {
  id: "services",
  label: "Services",
  href: "/services",
  children: [
    { id: "repairs", label: "Repairs", href: "/services/repairs" },
    { id: "parts", label: "Parts", href: "/services/parts" },
  ],
};
const ABOUT = {
  id: "about",
  label: "About",
  children: [
    { id: "story", label: "Our story", href: "/about/story" },
    { id: "team", label: "Team", href: "/about/team" },
  ],
};
const HOME = { id: "home", label: "Home", href: "/" };
const CONTACT = { id: "contact", label: "Contact", href: "/contact" };

function menuNode(id: string, links: readonly Record<string, unknown>[]) {
  return { id, type: "core/menu", version: 1, props: { links } };
}

function documentOf(...nodes: ReturnType<typeof menuNode>[]): BlockDocument {
  return JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes,
    })
  ) as BlockDocument;
}

async function drawn(
  document: BlockDocument,
  ctx: PageContext = createStandaloneContext({})
): Promise<{ body: HTMLElement; html: string }> {
  const html = await renderToHtml(
    <PageRenderer document={document} blocks={blocks} context={ctx} />
  );
  window.document.body.innerHTML = html;
  return { body: window.document.body, html };
}

/** The list a toggle opens, found as the browser finds it: by its id. */
function opened(toggle: HTMLElement): HTMLElement {
  const id = toggle.getAttribute("popovertarget");
  expect(id, "the toggle names a popover").toBeTruthy();
  const list = window.document.getElementById(id!);
  expect(list, `a list with the id ${id}`).not.toBeNull();
  return list!;
}

/** What each child of a list item is, in order. */
function shape(item: Element): string[] {
  return [...item.children].map(child => {
    if (child.matches("a")) return `link ${child.textContent}`;
    if (child.matches("button"))
      return `toggle ${child.getAttribute("aria-label") ?? child.textContent}`;
    if (child.matches("details"))
      return `fold ${child.querySelector("summary")?.textContent}`;
    if (child.matches("ul[popover]")) return "dropdown";
    return child.tagName.toLowerCase();
  });
}

/**
 * The page with the menu's own rules taken out. jsdom applies the base rules
 * but none inside `@supports`, so it would hide the toggles and the lists as
 * a browser with no popover does, and name nothing it hides. Without them
 * every part is in the tree, as in a browser with popover while a list is
 * open; what shows in which browser is the browser test's to say.
 */
function withoutMenuRules(body: HTMLElement): HTMLElement {
  for (const style of body.querySelectorAll("style")) {
    if (style.textContent?.includes("data-nx-menu-dropdown")) style.remove();
  }
  return body;
}

afterEach(() => {
  window.document.body.innerHTML = "";
});

describe("core/menu's dropdowns on the published page", () => {
  it("draws a link top with a separate arrow toggle, and a label-only top as its own toggle", async () => {
    const { body } = await drawn(
      documentOf(menuNode("menu", [HOME, SERVICES, ABOUT, CONTACT]))
    );
    const nav = within(withoutMenuRules(body)).getByRole("navigation", {
      name: "Menu",
    });
    const items = [...nav.querySelectorAll(":scope > ul > li")];
    expect(items.map(shape)).toEqual([
      ["link Home"],
      // The top link goes to its page; the arrow beside it opens the list.
      [
        "link Services",
        "toggle More in Services",
        "fold More in Services",
        "dropdown",
      ],
      // A label only: the whole label opens the list.
      ["toggle About", "fold About", "dropdown"],
      ["link Contact"],
    ]);
    // The arrow is named for screen readers and draws no word of its own.
    const arrow = within(nav).getByRole("button", { name: "More in Services" });
    expect(arrow.textContent).toBe("");
    const about = within(nav).getByRole("button", { name: "About" });
    expect(about.textContent).toBe("About");
  });

  it("opens each dropdown as an auto popover from a plain button, with no script", async () => {
    const { body, html } = await drawn(
      documentOf(menuNode("menu", [SERVICES, ABOUT]))
    );
    const nav = within(withoutMenuRules(body)).getByRole("navigation");
    for (const [name, links] of [
      ["More in Services", ["Repairs", "Parts"]],
      ["About", ["Our story", "Team"]],
    ] as const) {
      const toggle = within(nav).getByRole("button", { name });
      expect(toggle.getAttribute("type")).toBe("button");
      // `popovertarget` alone: the browser toggles, and it says whether the
      // list is open, so no `aria-expanded` is written that could go stale.
      expect(toggle.hasAttribute("popovertargetaction")).toBe(false);
      expect(toggle.hasAttribute("aria-expanded")).toBe(false);
      const list = opened(toggle);
      // "auto": Escape, a click outside and opening another close it.
      expect(list.getAttribute("popover")).toBe("auto");
      expect(
        within(list)
          .getAllByRole("link")
          .map(link => link.textContent)
      ).toEqual(links);
      // The list comes right after its toggle and fold, so the next Tab
      // after the toggle moves into it.
      expect(list.previousElementSibling?.matches("details")).toBe(true);
      expect(list.previousElementSibling?.previousElementSibling).toBe(toggle);
    }
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it("folds each dropdown's sub-links under a <details> for a browser with no popover", async () => {
    const { body } = await drawn(
      documentOf(menuNode("menu", [SERVICES, ABOUT]))
    );
    const folds = [...body.querySelectorAll("nav details")];
    expect(folds.map(fold => fold.hasAttribute("open"))).toEqual([
      false,
      false,
    ]);
    // The fold holds only its summary; the list follows it, so the list is
    // never inside a closed <details> when it opens as a popover.
    for (const fold of folds) {
      expect([...fold.children].map(child => child.tagName)).toEqual([
        "SUMMARY",
      ]);
      expect(fold.nextElementSibling?.getAttribute("popover")).toBe("auto");
    }
  });

  it("places each list under its own item: the item is the anchor the list names", async () => {
    const { body } = await drawn(
      documentOf(menuNode("menu", [SERVICES, ABOUT]))
    );
    const lists = [...body.querySelectorAll<HTMLElement>("nav ul[popover]")];
    const anchors = lists.map(list => {
      const item = list.parentElement as HTMLElement;
      const name = item.style.getPropertyValue("anchor-name");
      expect(name).toMatch(/^--nx-menu-[A-Za-z0-9_-]+$/);
      expect(list.style.getPropertyValue("position-anchor")).toBe(name);
      return name;
    });
    expect(new Set(anchors).size).toBe(2);
  });

  it("gives every list its own id and anchor, across two menus on one page", async () => {
    const { body } = await drawn(
      documentOf(
        menuNode("header menu", [SERVICES, ABOUT]),
        menuNode("footer.menu", [SERVICES, ABOUT])
      )
    );
    const lists = [...body.querySelectorAll<HTMLElement>("ul[popover]")];
    expect(lists).toHaveLength(4);
    const ids = lists.map(list => list.id);
    expect(new Set(ids).size).toBe(4);
    // Usable as an id and an anchor name whatever the node's id holds.
    for (const id of ids) expect(id).toMatch(/^nx-menu-[A-Za-z0-9_-]+$/);
    const anchors = lists.map(list =>
      list.style.getPropertyValue("position-anchor")
    );
    expect(new Set(anchors).size).toBe(4);
    for (const toggle of body.querySelectorAll<HTMLElement>(
      "button[popovertarget]"
    )) {
      expect(opened(toggle).parentElement).toBe(toggle.parentElement);
    }
  });

  it("carries the dropdown rules once per page, the popover layout only where the browser has popover", async () => {
    const { body } = await drawn(
      documentOf(menuNode("a", [SERVICES]), menuNode("b", [ABOUT]))
    );
    const sheets = [...body.querySelectorAll("style")].filter(style =>
      style.textContent?.includes("data-nx-menu-dropdown")
    );
    expect(sheets).toHaveLength(1);
    const css = sheets[0]!.textContent ?? "";
    expect(css).toContain("@supports selector(:popover-open)");
    // Under its link where anchor positioning is supported (both names, for
    // Chromium 125 to 127 and later), a panel near the window's top where not.
    expect(css).toContain("@supports (anchor-name:--nx-a)");
    expect(css).toContain("@supports not (anchor-name:--nx-a)");
    expect(css).toContain("position-try-options:");
    expect(css).toContain("position-try-fallbacks:");
    // And, where neither below nor above has room, the window's height.
    expect(css).toContain("@position-try --nx-menu-in-window{");
    expect(css).toMatch(/position-try-fallbacks:[^;}]*--nx-menu-in-window/);
    expect(css).toContain("prefers-reduced-motion:reduce");
    // Words read but not shown (a link top's fold's name), hidden by the
    // standard visually hidden rule.
    expect(css).toMatch(
      /\[data-nx-visually-hidden\]\{position:absolute;width:1px;height:1px;[^}]*clip-path:inset\(50%\)/
    );
  });

  it("marks a label-only top's toggle and fold while one of its sub-links is the page, and a link top's link alone", async () => {
    // The page being read is "/about/team", one of About's sub-links, and
    // sits under "/services" for neither.
    const ctx = createStandaloneContext({
      entry: { id: "team" },
      entryCollection: "pages",
      resolveEntryLinks: async refs =>
        refs.map(({ id }) => (id === "team" ? { path: "/about/team" } : null)),
    });
    const teamServices = {
      ...SERVICES,
      children: [
        ...SERVICES.children,
        { id: "t", label: "Team", href: "/about/team" },
      ],
    };
    const { body } = await drawn(
      documentOf(menuNode("menu", [teamServices, ABOUT])),
      ctx
    );
    const area = (element: Element | null | undefined) =>
      element?.getAttribute("class")?.includes("current-area") === true;
    const [services, about] = [
      ...body.querySelectorAll("nav > ul > li"),
    ] as HTMLElement[];
    expect(area(services?.querySelector(":scope > a"))).toBe(true);
    expect(area(services?.querySelector(":scope > button"))).toBe(false);
    expect(area(services?.querySelector("summary"))).toBe(false);
    expect(area(about?.querySelector(":scope > button"))).toBe(true);
    expect(area(about?.querySelector("summary"))).toBe(true);
  });

  it("draws no dropdown parts for a top link with no sub-links", async () => {
    const { body } = await drawn(documentOf(menuNode("menu", [HOME, CONTACT])));
    expect(body.querySelector("nav button")).toBeNull();
    expect(body.querySelector("nav details")).toBeNull();
    expect(body.querySelector("nav [popover]")).toBeNull();
  });
});

describe("menuStemOf", () => {
  it("never gives two different nodes, or a node in a list and another outside it, one stem", () => {
    const stems = [
      menuStemOf("m", "0"),
      menuStemOf("m-0", undefined),
      menuStemOf("m_0", undefined),
      menuStemOf("m", "0-1"),
      menuStemOf("m-0", "1"),
      menuStemOf("header menu", undefined),
      menuStemOf("header-menu", undefined),
    ];
    expect(new Set(stems).size).toBe(stems.length);
    // Each is usable inside an id and a CSS anchor name.
    for (const stem of stems) expect(stem).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("a dropdown's room inside, on a site's page", () => {
  it("keeps the Menu's Dropdown padding on every side, over the page's room for list markers", async () => {
    const html = await renderToHtml(
      <PageRenderer
        document={documentOf(menuNode("a", [SERVICES]))}
        blocks={blocks}
        context={createStandaloneContext({})}
        siteStyles={{
          breakpoints: {
            viewport: [{ id: "base", label: "Desktop" }],
            container: [],
          },
          classes: [],
        }}
      />
    );
    const sheets = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)];
    // The page's own sheet, where the element defaults and the parts are
    // written in that order: the later rule of equal weight wins there.
    const page = sheets
      .map(match => match[1] ?? "")
      .find(css => css.includes(":where(.nx-pb-page) ul {"));
    // CONTROL: every list on the page is given room for its markers, which
    // a dropdown, drawn as a list, would otherwise take.
    expect(page).toMatch(
      /:where\(\.nx-pb-page\) ul \{[^}]*padding-inline-start: max\(2\.5em/
    );
    const dropdown = [...(page ?? "").matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter(([, selector]) =>
        /:where\(\.nx-bp-core--menu--dropdown\)\s*$/.test(selector ?? "")
      )
      .map(([, , body]) => body)
      .join(";");
    for (const side of [
      "block-start",
      "block-end",
      "inline-start",
      "inline-end",
    ]) {
      expect(dropdown).toMatch(
        new RegExp(
          `padding-${side}: [^;]*var\\(--nx-pb-menu-dropdown-padding\\)`
        )
      );
    }
  });
});
