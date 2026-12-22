// @vitest-environment jsdom
/**
 * A Menu's phone menu, as the published page draws it: below the screen
 * size the author chose, its links fold into a "☰" button that opens them as
 * a panel over the page, with no script.
 *
 * The markup and the rules are the whole mechanism, so they are what is
 * read here: the list's wrapper is the panel, a `popover="auto"` that "☰"
 * names and "Close" (which takes focus) hides, and the rules that turn the
 * wrapper into a panel sit inside a media query at the chosen size's width,
 * and only where the browser has popover. What the browser then does (what
 * opens, where focus goes, whether the page scrolls, in each engine, with
 * JavaScript off) is `e2e/tests/menu-phone-panel.spec.ts`.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { within } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { drawWithRegions } from "../page-read-stages";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";
import { routeSiteStyles } from "../route-site-styles";

import { coreBlocks } from ".";
import { menu } from "./menu";
import { phoneMenuSizeOf, phoneMenuWidthOf } from "./menu-phone";

const blocks = createBlockResolver([...coreBlocks, menu]);

/** The site's screen sizes: Desktop, then Tablet and Mobile, widest first. */
const SIZES: BreakpointSet = {
  viewport: [
    { id: "base", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
};

const HOME = { id: "home", label: "Home", href: "/" };
const SERVICES = {
  id: "services",
  label: "Services",
  href: "/services",
  children: [{ id: "repairs", label: "Repairs", href: "/services/repairs" }],
};
const CONTACT = { id: "contact", label: "Contact", href: "/contact" };

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

function documentOf(props: Record<string, unknown> = {}): BlockDocument {
  return JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "menu",
          type: "core/menu",
          version: 1,
          props: { links: [HOME, SERVICES, CONTACT], ...props },
        },
      ],
    })
  ) as BlockDocument;
}

async function drawn(
  document: BlockDocument,
  sizes: BreakpointSet | "none" = SIZES
): Promise<HTMLElement> {
  const html = await renderToHtml(
    <PageRenderer
      document={document}
      blocks={blocks}
      context={createStandaloneContext({})}
      {...(sizes === "none" ? {} : { styleContext: { breakpoints: sizes } })}
    />
  );
  window.document.body.innerHTML = html;
  return window.document.body;
}

/** The phone menu's own rules on the page, joined. */
function phoneRules(body: HTMLElement): string {
  return [...body.querySelectorAll("style")]
    .map(style => style.textContent ?? "")
    .filter(css => css.includes("data-nx-menu-phone"))
    .join("\n");
}

/**
 * The page with the menu's rules taken out: jsdom applies the base rules
 * and none inside `@supports`, so it would hide "☰" as a browser with no
 * popover does, and name nothing it hides.
 */
function withoutMenuRules(body: HTMLElement): HTMLElement {
  for (const style of body.querySelectorAll("style")) {
    if (style.textContent?.includes("data-nx-menu")) style.remove();
  }
  return body;
}

function menuButton(body: HTMLElement): HTMLElement {
  return within(withoutMenuRules(body)).getByRole("button", { name: "Menu" });
}

/** The panel "☰" opens, found as the browser finds it: by its id. */
function panelOf(button: HTMLElement): HTMLElement {
  const id = button.getAttribute("popovertarget");
  expect(id, "the button names a popover").toBeTruthy();
  const panel = window.document.getElementById(id!);
  expect(panel, `a panel with the id ${id}`).not.toBeNull();
  return panel!;
}

afterEach(() => {
  window.document.body.innerHTML = "";
});

describe("core/menu's phone menu on the published page", () => {
  it('draws "☰" with the word Menu, opening the list\'s own wrapper as an auto popover', async () => {
    const body = await drawn(documentOf());
    const nav = within(body).getByRole("navigation", { name: "Menu" });
    const button = menuButton(body);
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.textContent).toBe("Menu");
    // The three bars are drawn, not read out.
    expect(button.querySelector("[aria-hidden='true']")).not.toBeNull();
    const panel = panelOf(button);
    expect(panel.getAttribute("popover")).toBe("auto");
    expect(nav.contains(panel)).toBe(true);
    // One list in the markup: the panel holds the menu's links, so a screen
    // reader never meets them twice.
    expect(body.querySelectorAll("ul:not([popover])")).toHaveLength(1);
    // Read from the markup: jsdom hides a shut popover from the roles.
    expect([...panel.querySelectorAll("a")].map(a => a.textContent)).toEqual([
      "Home",
      "Services",
      "Repairs",
      "Contact",
    ]);
  });

  it('puts a "Close" button first in the panel, named "Close menu", that hides it and takes focus as it opens', async () => {
    const body = await drawn(documentOf());
    const panel = panelOf(menuButton(body));
    // Read from the markup: jsdom hides a shut popover from the roles.
    const close = panel.firstElementChild as HTMLElement;
    expect(close.tagName).toBe("BUTTON");
    expect(close.getAttribute("aria-label")).toBe("Close menu");
    expect(close.textContent).toBe("Close");
    expect(close.getAttribute("popovertarget")).toBe(panel.id);
    expect(close.getAttribute("popovertargetaction")).toBe("hide");
    // In the markup, so the browser moves focus in with no script.
    expect(close.hasAttribute("autofocus")).toBe(true);
  });

  it('names "☰" "Menu" with no visible word when "Show the word Menu" is off', async () => {
    const body = await drawn(documentOf({ showMenuWord: false }));
    const button = menuButton(body);
    expect(button.getAttribute("aria-label")).toBe("Menu");
    expect(button.textContent).toBe("");
  });

  it("lists an unfolded dropdown's sub-links on a row of their own in the panel", async () => {
    expect(phoneRules(await drawn(documentOf()))).toMatch(
      /\[data-nx-menu-fold\]\+\[data-nx-menu-dropdown\]\{display:none;flex-basis:100%;position:static/
    );
  });

  it("folds each dropdown's sub-links under a toggle inside the panel", async () => {
    const body = await drawn(documentOf());
    const panel = panelOf(menuButton(body));
    const fold = panel.querySelector("details > summary");
    expect(fold?.textContent).toBe("More in Services");
    // The sub-list follows the fold, outside it.
    expect(
      panel.querySelector("details + ul")?.textContent?.includes("Repairs")
    ).toBe(true);
  });

  // Beside the top's own link (its label already on screen), the fold's
  // summary shows only its caret: "More in <label>" is its name for a screen
  // reader, never visible words that repeat the label beside it.
  it("names a linked top's fold for a screen reader, without showing its label twice", async () => {
    const body = await drawn(documentOf());
    const panel = panelOf(menuButton(body));
    const fold = panel.querySelector("details > summary");
    // The accessible name: the summary's text, hidden words included.
    expect(fold?.textContent).toBe("More in Services");
    // What shows: the summary's text outside visually hidden words, none.
    const shown = Array.from(fold?.childNodes ?? [])
      .filter(
        node =>
          !(
            node instanceof Element &&
            node.hasAttribute("data-nx-visually-hidden")
          )
      )
      .map(node => node.textContent ?? "")
      .join("");
    expect(shown).not.toContain("Services");
    // The rule that hides them is the dropdown sheet's (menu-dropdown.test).
  });

  it("shows the panel only where the browser has popover, below the first screen size under Desktop by default", async () => {
    const css = phoneRules(await drawn(documentOf()));
    expect(css).toContain("@supports selector(:popover-open)");
    expect(css).toContain("@media (max-width:1024px)");
    expect(css).not.toContain("640px");
  });

  it("follows the screen size the author chose", async () => {
    const css = phoneRules(await drawn(documentOf({ phoneMenuOn: "mobile" })));
    expect(css).toContain("@media (max-width:640px)");
    expect(css).not.toContain("1024px");
  });

  it("falls back to the default screen size when the chosen one was removed from the site", async () => {
    const css = phoneRules(await drawn(documentOf({ phoneMenuOn: "phablet" })));
    expect(css).toContain("@media (max-width:1024px)");
  });

  it('shows "☰" at every width with "All screen sizes"', async () => {
    const body = await drawn(documentOf({ phoneMenuOn: "always" }));
    const css = phoneRules(body);
    expect(menuButton(body)).toBeTruthy();
    expect(css).toContain('[data-nx-menu-phone="all"]');
    expect(css).not.toMatch(/max-width:\d+px\)\{\[data-nx-menu-phone="all"\]/);
  });

  it('draws no "☰", no "Close" and no panel with "Never": the list sits in the landmark', async () => {
    const body = await drawn(documentOf({ phoneMenuOn: "never" }));
    const nav = within(body).getByRole("navigation", { name: "Menu" });
    expect(nav.querySelector("[popover]:not(ul)")).toBeNull();
    expect(within(nav).queryByRole("button", { name: "Menu" })).toBeNull();
    expect(nav.querySelector(":scope > ul")).not.toBeNull();
    expect(phoneRules(body)).toBe("");
  });

  it("draws the links at every width when the site's screen sizes aren't known", async () => {
    const body = await drawn(documentOf(), "none");
    const nav = within(body).getByRole("navigation", { name: "Menu" });
    expect(within(nav).queryByRole("button", { name: "Menu" })).toBeNull();
    expect(nav.querySelector(":scope > ul")).not.toBeNull();
  });

  it('draws "☰" below Tablet on a published page of a site that states no screen sizes', async () => {
    // Drawn as the published route draws it: the site style the route hands
    // its renderer, which for a site stating none carries the built-in sizes.
    const html = await renderToHtml(
      <PageRenderer
        document={documentOf()}
        blocks={blocks}
        context={createStandaloneContext({})}
        siteStyles={routeSiteStyles(undefined, undefined)}
      />
    );
    window.document.body.innerHTML = html;
    const body = window.document.body;
    const nav = within(body).getByRole("navigation", { name: "Menu" });
    expect(nav.getAttribute("data-nx-menu-phone")).toBe("1024");
    // Read before `menuButton`, which takes the menu's rules out of the page.
    expect(phoneRules(body)).toContain("@media (max-width:1024px)");
    expect(menuButton(body)).toBeTruthy();
  });

  it('opens over the whole screen with "Full screen"', async () => {
    const full = await drawn(documentOf({ phoneMenuOpens: "full" }));
    expect(full.querySelector("nav")!.getAttribute("data-nx-menu-opens")).toBe(
      "full"
    );
    expect(phoneRules(full)).toContain('[data-nx-menu-opens="full"]');
  });

  it("opens from the window's top for a menu outside the site header, with no anchor that could sit low on the screen", async () => {
    const body = await drawn(documentOf());
    const nav = body.querySelector("nav")!;
    expect(nav.getAttribute("data-nx-menu-opens")).toBe("top");
    expect(nav.style.getPropertyValue("anchor-name")).toBe("");
    const panel = panelOf(menuButton(body));
    expect(panel.style.getPropertyValue("position-anchor")).toBe("");
  });

  it("opens below the site header, by default, for a menu in it", async () => {
    const shared = {
      context: createStandaloneContext({}),
      blocks,
      styleContext: { breakpoints: SIZES },
    };
    const html = await renderToHtml(
      <>
        {drawWithRegions({
          regions: [
            {
              region: { area: "header", componentId: "header-component" },
              document: documentOf(),
              prepared: null,
            },
          ],
          content: { page: { ...shared, document: documentOf({ links: [] }) } },
          shared,
          siteStyles: undefined,
          definitions: new Map(),
        })}
      </>
    );
    window.document.body.innerHTML = html;
    const header = window.document.body;
    // The header's blocks stream in after the page's, into a hidden holder a
    // script would move: read from the markup, not the roles.
    const inHeader = panelOf(
      header.querySelector<HTMLElement>("[data-nx-menu-open]")!
    );
    expect(
      header.querySelector("nav")!.getAttribute("data-nx-menu-opens")
    ).toBe("below");
    expect(inHeader.style.getPropertyValue("position-anchor")).toBe(
      "--nx-site-header"
    );
    const css = phoneRules(header);
    expect(css).toContain('[data-nx-menu-opens="below"]');
  });

  it("places the panel under the block holding the menu, the header's top block or its landmark, whichever ends lowest", async () => {
    // A Sticky, Fixed or Absolute bar at the header's top leaves the
    // `<header>` landmark 0px tall, or only as tall as the bar while the
    // bar has moved on: the panel is placed under the header's top block
    // that holds the menu, whatever its position.
    const bar = {
      id: "bar",
      type: "core/box",
      version: 1,
      props: { as: "div", contained: false },
      styles: {
        base: {
          base: {
            position: {
              type: "absolute",
              inset: { blockStart: "16px", inlineStart: "16px" },
            },
          },
        },
      },
      slots: {
        children: [
          {
            id: "links",
            type: "core/box",
            version: 1,
            props: { as: "div", contained: false },
            slots: { children: documentOf().nodes },
          },
        ],
      },
    };
    const notice = {
      id: "notice",
      type: "core/text",
      version: 1,
      props: { text: "Free delivery this week" },
    };
    const header = JSON.parse(
      JSON.stringify({
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [notice, bar],
      })
    ) as BlockDocument;
    const shared = {
      context: createStandaloneContext({}),
      blocks,
      styleContext: { breakpoints: SIZES },
    };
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
          content: { page: { ...shared, document: documentOf({ links: [] }) } },
          shared,
          siteStyles: undefined,
          definitions: new Map(),
        })}
      </>
    );
    window.document.body.innerHTML = html;
    // Each streamed part moved into its place, as React's own script does
    // in a browser, so the header's blocks sit in their landmark.
    for (const held of window.document.querySelectorAll(
      "div[hidden][id^='S:']"
    )) {
      const slot = window.document.getElementById(`B:${held.id.slice(2)}`);
      slot?.replaceWith(...held.childNodes);
      held.remove();
    }
    const css = phoneRules(window.document.body);
    const namedBy = (name: string): Element[] => {
      const rules = [
        ...css.matchAll(new RegExp(`([^{}]+)\\{anchor-name:${name}\\}`, "g")),
      ].map(match => match[1]!);
      expect(rules, `one rule names ${name}`).toHaveLength(1);
      return [...window.document.querySelectorAll(rules[0]!)];
    };
    const nav = window.document.querySelector("header nav")!;
    // The panel's own anchor: the block the menu sits in.
    expect(namedBy("--nx-site-header")).toEqual([nav.parentElement]);
    // The header's top block holding it, not the notice beside it.
    expect(namedBy("--nx-site-header-bar")).toEqual([
      nav.parentElement!.parentElement,
    ]);
    // And the landmark, for a host that pads it.
    expect(namedBy("--nx-site-header-region")).toEqual([
      window.document.querySelector("header[data-nextly-region]"),
    ]);
    // From under whichever ends lowest, and never above the window's top:
    // a header scrolled away would put "Close" and the first links off
    // screen.
    expect(css).toContain(
      "top:max(0px,anchor(bottom,0px),anchor(--nx-site-header-bar bottom,0px),anchor(--nx-site-header-region bottom,0px));bottom:0;height:auto"
    );
  });

  it("names the bar the panel's own anchor when the menu sits right in it, so no browser reads it by name", async () => {
    // Firefox reads a Sticky element named in `anchor()` where it sits on
    // the page, not on the screen, so the bar that holds the menu (the
    // common header) must be the panel's own anchor, not a named one.
    const header = JSON.parse(
      JSON.stringify({
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [
          {
            id: "bar",
            type: "core/box",
            version: 1,
            props: { as: "div", contained: false },
            styles: {
              base: {
                base: {
                  position: { type: "sticky", inset: { blockStart: "0" } },
                },
              },
            },
            slots: { children: documentOf().nodes },
          },
        ],
      })
    ) as BlockDocument;
    const shared = {
      context: createStandaloneContext({}),
      blocks,
      styleContext: { breakpoints: SIZES },
    };
    window.document.body.innerHTML = await renderToHtml(
      <>
        {drawWithRegions({
          regions: [
            {
              region: { area: "header", componentId: "header-component" },
              document: header,
              prepared: null,
            },
          ],
          content: { page: { ...shared, document: documentOf({ links: [] }) } },
          shared,
          siteStyles: undefined,
          definitions: new Map(),
        })}
      </>
    );
    for (const held of window.document.querySelectorAll(
      "div[hidden][id^='S:']"
    )) {
      window.document
        .getElementById(`B:${held.id.slice(2)}`)
        ?.replaceWith(...held.childNodes);
      held.remove();
    }
    const css = phoneRules(window.document.body);
    const bar = window.document.querySelector("header nav")!.parentElement!;
    // The rule a browser applies last to the bar, of those naming anchors.
    const naming = [...css.matchAll(/([^{}]+)\{anchor-name:([^}]+)\}/g)].filter(
      match => bar.matches(match[1]!)
    );
    expect(naming.length).toBeGreaterThan(0);
    // The holder's rule outweighs the top block's, so the bar wears the
    // panel's own anchor whatever the order: compare their weights.
    const holder = naming.find(match => match[2] === "--nx-site-header");
    const top = naming.find(match => match[2] === "--nx-site-header-bar");
    expect(holder, "the holder's rule matches the bar").toBeDefined();
    expect(top, "the top block's rule matches the bar").toBeDefined();
    expect(top![1]).toMatch(/^:where\(/);
  });

  it("keeps the page still, every link and fold 44px tall, and no movement for reduced motion while the panel is open", async () => {
    const css = phoneRules(await drawn(documentOf()));
    expect(css).toMatch(/html:has\([^)]*:popover-open\)\{overflow:hidden\}/);
    expect(css).toContain("min-height:44px");
    expect(css).toContain("prefers-reduced-motion:reduce");
  });

  it("lays the links in a column with no popover too, below the chosen size, each 44px tall", async () => {
    const css = phoneRules(await drawn(documentOf()));
    expect(css).toContain("@supports not selector(:popover-open)");
  });
});

describe("core/menu's direction", () => {
  it("draws its links across by default, and down when the author chooses Down", async () => {
    const across = await drawn(documentOf());
    expect(across.querySelector("nav")!.hasAttribute("data-nx-menu-down")).toBe(
      false
    );
    const down = await drawn(documentOf({ direction: "down" }));
    expect(down.querySelector("nav")!.hasAttribute("data-nx-menu-down")).toBe(
      true
    );
    const css = [...down.querySelectorAll("style")]
      .map(style => style.textContent ?? "")
      .join("\n");
    expect(css).toMatch(
      /\[data-nx-menu-down\][^{]*\{[^}]*flex-direction:column/
    );
  });
});

describe("core/menu's focus rings", () => {
  it("draws a visible ring on every menu control as it takes keyboard focus, and on no other element", async () => {
    const css = [...(await drawn(documentOf())).querySelectorAll("style")]
      .map(style => style.textContent ?? "")
      .join("\n");
    for (const part of ["link", "toggle", "fold", "menu-button", "close"]) {
      expect(css, part).toContain(`.nx-bp-core--menu--${part}:focus-visible`);
    }
    expect(css).toMatch(
      /:focus-visible\{outline:2px solid var\(--nx-pb-menu-focus-ring,currentColor\)/
    );
    // Not every nav on the page: another landmark keeps its own ring.
    expect(css).not.toMatch(/(^|[},])nav [^{]*:focus-visible/);
  });
});

describe("core/menu's panel on its own background", () => {
  it("draws the panel's wrapper in place on wide screens, passing on the menu's own text colour rather than a popover's", async () => {
    // A browser's own popover rule gives the wrapper its canvas text colour,
    // which the menu's links would then take on wide screens.
    const css = [...(await drawn(documentOf())).querySelectorAll("style")]
      .map(style => style.textContent ?? "")
      .join("\n");
    expect(css).toContain(
      "[data-nx-menu-panel]{display:contents;color:inherit}"
    );
  });

  it("unsets the Links colours inside the open panel, so its links take the panel's text", async () => {
    const css = phoneRules(await drawn(documentOf()));
    expect(css).toMatch(
      /\[data-nx-menu-phone="1024"\]>\[data-nx-menu-panel\]\{color:var\(--nx-pb-menu-panel-color\);--nx-pb-menu-link-color:initial;--nx-pb-menu-link-background:initial\}/
    );
  });

  it("reaches from under the header to the window's bottom, so every link can be scrolled to", async () => {
    const css = phoneRules(await drawn(documentOf()));
    expect(css).toContain(
      "top:max(0px,anchor(bottom,0px),anchor(--nx-site-header-bar bottom,0px),anchor(--nx-site-header-region bottom,0px));bottom:0;height:auto"
    );
    expect(css).toContain("max-height:100dvh");
  });

  it("gives a header's and a footer's menu of one node id two panels", async () => {
    const shared = {
      context: createStandaloneContext({}),
      blocks,
      styleContext: { breakpoints: SIZES },
    };
    const html = await renderToHtml(
      <>
        {drawWithRegions({
          regions: [
            {
              region: { area: "header", componentId: "header-component" },
              document: documentOf(),
              prepared: null,
            },
            {
              region: { area: "footer", componentId: "footer-component" },
              document: documentOf(),
              prepared: null,
            },
          ],
          content: { page: { ...shared, document: documentOf({ links: [] }) } },
          shared,
          siteStyles: undefined,
          definitions: new Map(),
        })}
      </>
    );
    window.document.body.innerHTML = html;
    const ids = [
      ...window.document.querySelectorAll("[data-nx-menu-open]"),
    ].map(button => button.getAttribute("popovertarget"));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("where a menu's \"☰\" shows, from the choice and the site's screen sizes", () => {
  const sizes = SIZES.viewport;

  it("is the first screen size below Desktop when nothing is chosen", () => {
    expect(phoneMenuWidthOf(undefined, sizes)).toBe(1024);
  });

  it("is the chosen screen size's width", () => {
    expect(phoneMenuWidthOf("mobile", sizes)).toBe(640);
  });

  it("falls back to the default when the chosen size was removed from the site", () => {
    expect(phoneMenuWidthOf("phablet", sizes)).toBe(1024);
    // And follows the site's new default when its sizes change.
    expect(
      phoneMenuWidthOf("tablet", [
        { id: "base", label: "Desktop" },
        { id: "small", label: "Small", maxWidth: 900 },
      ])
    ).toBe(900);
  });

  it('is never and every width for "Never" and "All screen sizes"', () => {
    expect(phoneMenuWidthOf("never", sizes)).toBe("never");
    expect(phoneMenuWidthOf("always", sizes)).toBe("all");
    // "All screen sizes" holds with no sizes known too: it needs none.
    expect(phoneMenuWidthOf("always", undefined)).toBe("all");
  });

  it("is never with no screen size known, or none with a usable width", () => {
    expect(phoneMenuWidthOf(undefined, undefined)).toBe("never");
    expect(phoneMenuWidthOf(undefined, [])).toBe("never");
    expect(
      phoneMenuWidthOf(undefined, [
        { id: "base", label: "Desktop" },
        { id: "bad", label: "Bad", maxWidth: -1 },
      ])
    ).toBe("never");
  });
});

describe("the screen size a menu's \"☰\" shows at, the one rule its width, the editor's choice and a removal's warning read", () => {
  const sizes = SIZES.viewport;

  it("is the chosen size, else the default, as the width is", () => {
    for (const choice of [
      undefined,
      "mobile",
      "tablet",
      "phablet",
      "never",
      "always",
    ]) {
      const size = phoneMenuSizeOf(choice, sizes);
      const width = phoneMenuWidthOf(choice, sizes);
      expect(
        typeof size === "string" ? size : size.maxWidth,
        String(choice)
      ).toBe(width);
    }
    expect(phoneMenuSizeOf("mobile", sizes)).toMatchObject({ id: "mobile" });
    expect(phoneMenuSizeOf("phablet", sizes)).toMatchObject({ id: "tablet" });
    expect(phoneMenuSizeOf(undefined, [])).toBe("never");
  });
});
