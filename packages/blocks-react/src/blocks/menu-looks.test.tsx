// @vitest-environment jsdom
/**
 * How a Menu's parts look, from the Menu's own Style.
 *
 * Each value in the Menu's Style group is a custom property on the Menu's
 * root. The menu's rules read each one on the element it is for: a link,
 * a hovered, focused or pressed link, the current link and area, a dropdown,
 * "☰" and the phone panel. Read here off the rules and the page's sheet.
 * What a browser then paints (one hovered link recoloured and not the rest,
 * a dropdown in the top layer taking its background) is
 * `e2e/tests/menu-phone-panel.spec.ts`.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  isTokenRef,
  type BlockDocument,
  type BreakpointSet,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from ".";
import { menu } from "./menu";

const blocks = createBlockResolver([...coreBlocks, menu]);

const SIZES: BreakpointSet = {
  viewport: [
    { id: "base", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
  ],
  container: [],
};

const LINKS = [
  { id: "home", label: "Home", href: "/" },
  {
    id: "services",
    label: "Services",
    href: "/services",
    children: [{ id: "repairs", label: "Repairs", href: "/services/repairs" }],
  },
];

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

/** Every rule on the page, joined: the site's sheet and the menu's own. */
async function pageCss(styles?: NodeStyles): Promise<string> {
  const document = JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "menu",
          type: "core/menu",
          version: 1,
          props: { links: LINKS },
          ...(styles === undefined ? {} : { styles }),
        },
      ],
    })
  ) as BlockDocument;
  window.document.body.innerHTML = await renderToHtml(
    <PageRenderer
      document={document}
      blocks={blocks}
      context={createStandaloneContext({})}
      siteStyles={{ breakpoints: SIZES }}
    />
  );
  // One spelling of every rule: the page's sheet is written spaced, the
  // menu's own rules packed.
  return [...window.document.querySelectorAll("style")]
    .map(style => style.textContent ?? "")
    .join("\n")
    .replace(/\s*([{};:,])\s*/g, "$1");
}

/**
 * The declarations of every rule naming exactly `selector` among its
 * selectors, joined: a rule may list several (a link, a toggle, a fold).
 */
function ruleFor(css: string, selector: string): string {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) =>
      (selectors ?? "").split(",").some(each => each.trim() === selector)
    )
    .map(([, , declarations]) => declarations ?? "");
  expect(found.length, `a rule for ${selector}`).toBeGreaterThan(0);
  return found.join(";");
}

/** A part's class selector, as the page draws it. */
const part = (name: string) => `.nx-bp-core--menu--${name}`;

afterEach(() => {
  window.document.body.innerHTML = "";
});

/** Every value a block's styles hold, with the property that holds it. */
function valuesOf(styles: NodeStyles | undefined): [string, unknown][] {
  return Object.values(styles ?? {}).flatMap(byBreakpoint =>
    Object.values(byBreakpoint ?? {}).flatMap(values =>
      Object.entries(values ?? {})
    )
  );
}

/** Whether a colour value is one a site's light and dark modes both follow. */
function followsTheSite(value: unknown): boolean {
  return (
    isTokenRef(value) ||
    value === "inherit" ||
    value === "transparent" ||
    value === "currentColor" ||
    // The Menu's own Style value, whose default is checked here too.
    (typeof value === "string" && value.startsWith("var(--nx-pb-menu-"))
  );
}

/** Whether a stored value is a colour (by its property, or its own shape). */
function isColour(property: string, value: unknown): boolean {
  if (/color|background/i.test(property)) return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(([key, inner]) => isColour(key, inner));
}

describe("a Menu's looks take the site's variables", () => {
  it("holds no fixed colour in its defaults, its root's or any part's", () => {
    const defaults = [
      ...valuesOf(menu.baseStyles),
      ...Object.values(menu.parts ?? {}).flatMap(each =>
        valuesOf(each.baseStyles)
      ),
    ];
    const colours = defaults.filter(([property, value]) =>
      isColour(property, value)
    );
    expect(colours.length).toBeGreaterThan(0);
    const fixed = colours.filter(([, value]) => {
      if (followsTheSite(value)) return false;
      // A border: its colour, by the same rule.
      if (typeof value === "object" && value !== null && "color" in value) {
        return !followsTheSite((value as { color: unknown }).color);
      }
      return true;
    });
    expect(fixed).toEqual([]);
  });

  it("gives a dropdown and the phone menu the site's page colour, which its dark mode changes", async () => {
    const css = await pageCss();
    // The block's own defaults, on every Menu's root, at no weight, under
    // every author's value.
    const root = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selectors]) => (selectors ?? "").includes("nx-bt-core--menu"))
      .map(([, , declarations]) => declarations ?? "")
      .join(";");
    expect(root).toContain(
      "--nx-pb-menu-dropdown-background:var(--site-color-background)"
    );
    expect(root).toContain(
      "--nx-pb-menu-panel-background:var(--site-color-background)"
    );
    // The site's sheet declares that variable for light, and again for dark.
    expect(css).toContain("--site-color-background:#ffffff");
    expect(css).toContain("--site-color-background:#0b0f19");
  });
});

describe("each of a Menu's style values reaches the element it is for", () => {
  it("leaves the menu's own text colour to its links on wide screens: the panel's colour is read only once it is a panel", async () => {
    // The panel's wrapper is drawn in place there (display: contents), and
    // still passes on what it sets: a text colour on it would recolour the
    // menu's row.
    const panel = menu.parts?.["phone-menu"]?.baseStyles?.base?.base ?? {};
    expect(Object.keys(panel)).not.toContain("color");
    const css = await pageCss();
    expect(css).toContain("--nx-pb-menu-panel-color:var(--site-color-text)");
    const panelRule =
      '[data-nx-menu-phone="1024"]>[data-nx-menu-panel]{color:var(--nx-pb-menu-panel-color)';
    expect(css).toContain(panelRule);
    // Only where it is a panel: under the width, where popover is.
    expect(css.indexOf(panelRule)).toBeGreaterThan(
      css.indexOf(
        "@supports selector(:popover-open){@media (max-width:1024px){"
      )
    );
  });

  it("keeps the current link's and area's own look in a state the author left unset", async () => {
    const css = await pageCss();
    expect(ruleFor(css, `${part("current-link")}:hover`)).toContain(
      "color:var(--nx-pb-menu-link-hover-color,var(--nx-pb-menu-current-color,var(--nx-pb-menu-link-color)))"
    );
    expect(ruleFor(css, `${part("current-area")}:active`)).toContain(
      "background-color:var(--nx-pb-menu-link-pressed-background,var(--nx-pb-menu-area-background,var(--nx-pb-menu-link-background)))"
    );
    // At the plain link's weight, and after it, so it wins on a current link.
    expect(css.indexOf(`${part("current-link")}:hover{`)).toBeGreaterThan(
      css.indexOf(`${part("link")}:hover,`)
    );
  });

  it("unsets the Links colours inside a dropdown, so its links take the dropdown's text", async () => {
    expect(ruleFor(await pageCss(), part("dropdown"))).toContain(
      "--nx-pb-menu-link-color:initial;--nx-pb-menu-link-background:initial"
    );
  });

  it("reads each link state on the link in that state, never on the menu in it", async () => {
    const css = await pageCss();
    expect(ruleFor(css, part("link"))).toContain(
      "color:var(--nx-pb-menu-link-color)"
    );
    expect(ruleFor(css, `${part("link")}:hover`)).toContain(
      "color:var(--nx-pb-menu-link-hover-color,var(--nx-pb-menu-link-color))"
    );
    expect(ruleFor(css, `${part("link")}:focus-visible`)).toContain(
      "background-color:var(--nx-pb-menu-link-focus-background,var(--nx-pb-menu-link-background))"
    );
    expect(ruleFor(css, `${part("link")}:active`)).toContain(
      "color:var(--nx-pb-menu-link-pressed-color,var(--nx-pb-menu-link-color))"
    );
    // No rule reads a link variable under the whole menu's state.
    expect(css).not.toMatch(
      /nx-bt-core--menu:(hover|active|focus)[^{]*\{[^}]*--nx-pb-menu-link/
    );
  });

  it("reads the current link's, the current area's, a dropdown's, ☰'s and the panel's on their own elements", async () => {
    const css = await pageCss();
    expect(ruleFor(css, part("current-link"))).toContain(
      "font-weight:var(--nx-pb-menu-current-weight,600)"
    );
    expect(ruleFor(css, part("current-area"))).toContain(
      "color:var(--nx-pb-menu-area-color,var(--nx-pb-menu-link-color))"
    );
    // The current section's weight, inherited where the author sets none, so
    // a menu saved before the row existed draws its links as it did.
    expect(ruleFor(css, part("current-area"))).toContain(
      "font-weight:var(--nx-pb-menu-area-weight,inherit)"
    );
    const dropdown =
      ruleFor(css, `.nx-pb-page:where(${part("dropdown")})`) +
      ";" +
      ruleFor(css, part("dropdown"));
    for (const read of [
      "background-color:var(--nx-pb-menu-dropdown-background)",
      "border-radius:var(--nx-pb-menu-dropdown-radius)",
      "box-shadow:var(--nx-pb-menu-dropdown-shadow)",
      "padding:var(--nx-pb-menu-dropdown-padding)",
    ]) {
      expect(dropdown).toContain(read);
    }
    expect(ruleFor(css, part("menu-button"))).toContain(
      "background-color:var(--nx-pb-menu-button-background)"
    );
    expect(ruleFor(css, part("phone-menu"))).toContain(
      "padding:var(--nx-pb-menu-panel-padding)"
    );
    expect(ruleFor(css, `.nx-pb-page:where(${part("phone-menu")})`)).toContain(
      "background-color:var(--nx-pb-menu-panel-background)"
    );
    expect(css).toContain(
      "outline:2px solid var(--nx-pb-menu-focus-ring,currentColor)"
    );
  });

  it("writes an author's value as the custom property on the menu itself, in its resting state", async () => {
    const css = await pageCss({
      base: {
        base: { menuLinkHoverColor: "#c2410c", menuAlign: "space-between" },
      },
    });
    const own = css.match(
      /\.nx-pb-[a-z0-9]+\{[^}]*--nx-pb-menu-link-hover-color[^}]*\}/
    );
    expect(own?.[0]).toContain("--nx-pb-menu-link-hover-color:#c2410c");
    expect(own?.[0]).toContain("--nx-pb-menu-align:space-between");
  });

  it('spreads its links out with "Spread out", and spaces them by the Gap', async () => {
    const list = ruleFor(await pageCss(), part("list"));
    expect(list).toContain("justify-content:var(--nx-pb-menu-align)");
    expect(list).toContain("gap:.25rem var(--nx-pb-menu-gap)");
  });
});
