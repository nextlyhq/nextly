/**
 * A Menu's phone menu in Chromium, Firefox and WebKit, with JavaScript on and
 * off: below the screen size the author chose, "☰" stands in for the links
 * (with the word Menu unless that's turned off); pressing it opens the same
 * links as a panel over the page, below the header or full screen, with
 * "Close" taking focus and each dropdown's sub-links folded under a toggle;
 * the page behind doesn't scroll; Escape or "Close" closes it and puts focus
 * back on "☰". Every control draws a focus ring at 3:1 against its
 * background in light and dark, is large enough to press, and moves without
 * animation for a visitor who asks for reduced motion. The Menu's Style
 * values reach the element each is for: one link under the pointer, not
 * every link, and a dropdown and the panel drawn in the top layer.
 *
 * The page is the Menu exactly as the published renderer draws it (its
 * markup, its part styles, its own rules and the site's sheet), rendered
 * here in Node and served to each engine as it is, inside a site header. The
 * suite's `test` still signs the file in, as for every spec here, though no
 * page here talks to the server.
 *
 * Two browsers this can't launch are drawn by the same rules with the
 * feature taken out of them, which is what those browsers do with them:
 * - with no anchor positioning (Safari 18), the `@supports` test for it
 *   reads false, and "Below the header" opens from the window's top;
 * - with no popover (Firefox ESR 115), the `@supports` test for it reads
 *   false and the `popover` attributes do nothing (they are removed).
 *
 * Tab in WebKit is Option-Tab (Alt+Tab), as Safari does with "Press Tab to
 * highlight each item" on; Firefox on macOS tabs to links only with the
 * system's keyboard navigation on, so each run sets that pref.
 *
 * @module e2e/tests/menu-phone-panel.spec
 */
import {
  chromium,
  expect,
  firefox,
  webkit,
  type Browser,
  type BrowserContextOptions,
  type BrowserType,
  type Locator,
  type Page,
} from "@playwright/test";
import { existsSync } from "node:fs";

import { Fragment, createElement } from "react";
import { prerender } from "react-dom/static";

import { coreBlocks } from "../../packages/blocks-react/src/blocks";
import { menu } from "../../packages/blocks-react/src/blocks/menu";
import {
  ANCHOR_SUPPORT,
  POPOVER_SUPPORT,
} from "../../packages/blocks-react/src/blocks/menu-dropdown";
import { createStandaloneContext } from "../../packages/blocks-react/src/context";
import { drawWithRegions } from "../../packages/blocks-react/src/page-read-stages";
import { createBlockResolver } from "../../packages/blocks-react/src/resolver";
import { routeSiteStyles } from "../../packages/blocks-react/src/route-site-styles";

import { test } from "./support/test";

const LINKS = [
  { id: "home", label: "Home", href: "#top" },
  {
    id: "services",
    label: "Services",
    href: "#services",
    children: [
      { id: "repairs", label: "Repairs", href: "#repairs" },
      { id: "parts", label: "Parts", href: "#parts" },
    ],
  },
  {
    id: "about",
    label: "About",
    children: [
      { id: "story", label: "Our story", href: "#story" },
      { id: "team", label: "Team", href: "#team" },
    ],
  },
  { id: "contact", label: "Contact", href: "#contact" },
];

/** The site's screen sizes: Desktop, Tablet at 1024px, Mobile at 640px. */
const SIZES = {
  viewport: [
    { id: "base", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
};

/** A document holding one Menu with these props and styles, or nothing. */
function menuDocument(
  props: Record<string, unknown> | null,
  styles?: Record<string, unknown>
) {
  return {
    formatVersion: 1,
    kind: "page",
    nodes:
      props === null
        ? []
        : [
            {
              id: "main-menu",
              type: "core/menu",
              version: 1,
              props: { links: LINKS, ...props },
              ...(styles === undefined ? {} : { styles }),
            },
          ],
  } as const;
}

/**
 * A page whose site header holds the Menu, as the published page draws a
 * Layout's header: the header's region (`data-nextly-region`, which "Below
 * the header" places the panel under), named "Main menu" by being in it.
 * Prerendered whole, so nothing is left for a script to move into place.
 */
async function menuPage(
  props: Record<string, unknown> = {},
  styles?: Record<string, unknown>,
  sizes: "stated" | "none" = "stated"
): Promise<string> {
  const shared = {
    blocks: createBlockResolver([...coreBlocks, menu]),
    context: createStandaloneContext({}),
    // The site's screen sizes, as a host states them: with them the page
    // carries the site sheet, and the Menu places "☰" at their widths. A
    // site stating none is drawn with the site style the published route
    // hands its renderer, which carries the built-in sizes.
    ...(sizes === "stated" ? { styleContext: { breakpoints: SIZES } } : {}),
  };
  const { prelude } = await prerender(
    createElement(
      Fragment,
      null,
      ...drawWithRegions({
        regions: [
          {
            region: { area: "header", componentId: "site-header" },
            document: menuDocument(props, styles) as never,
            prepared: null,
          },
        ],
        content: { page: { ...shared, document: menuDocument(null) as never } },
        shared,
        siteStyles:
          sizes === "stated"
            ? undefined
            : routeSiteStyles(undefined, undefined),
        definitions: new Map(),
      })
    ),
    {
      onError(error) {
        throw error;
      },
    }
  );
  return sitePage(await new Response(prelude).text());
}

/**
 * A site page around the drawn parts: the header with the site's name before
 * the menu, and a page long enough to scroll.
 */
function sitePage(markup: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;background:var(--site-color-background,#fff);color:var(--site-color-text,#111)}
header[data-nextly-region]{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.75rem 1.25rem;border-bottom:1px solid #ccc}
header[data-nextly-region]>.nx-pb-page{display:flex;justify-content:flex-end}
main{padding:2rem 1.25rem 120rem}
</style></head><body>
<script>document.documentElement.setAttribute("data-ran","")</script>
${markup.replace(
  '<header data-nextly-region="header">',
  '<header data-nextly-region="header"><a href="#top" id="brand">Riverside Studio</a>'
)}
<main id="content"><p id="services">Services.</p><p id="story">Our story.</p></main>
</body></html>`;
}

/** The same page as a browser with no anchor positioning reads it. */
function withoutAnchors(html: string): string {
  return html
    .replaceAll(`@supports not ${ANCHOR_SUPPORT}`, "@supports not (nx-none:0)")
    .replaceAll(`@supports ${ANCHOR_SUPPORT}`, "@supports (nx-none:0)");
}

/** The same page as a browser with no popover reads it. */
function withoutPopover(html: string): string {
  return html
    .replaceAll(`@supports not ${POPOVER_SUPPORT}`, "@supports not (nx-none:0)")
    .replaceAll(`@supports ${POPOVER_SUPPORT}`, "@supports (nx-none:0)")
    .replace(/ popover(target|targetaction)?="[^"]*"/g, "");
}

const ENGINES: readonly {
  name: string;
  type: BrowserType;
  launch: Parameters<BrowserType["launch"]>[0];
  tab: string;
}[] = [
  { name: "chromium", type: chromium, launch: {}, tab: "Tab" },
  {
    name: "firefox",
    type: firefox,
    launch: { firefoxUserPrefs: { "accessibility.tabfocus": 7 } },
    tab: "Tab",
  },
  { name: "webkit", type: webkit, launch: {}, tab: "Alt+Tab" },
];

/** Each choice of "Collapse at", and the widths it shows "☰" at. */
const CHOICES: readonly {
  name: string;
  props: Record<string, unknown>;
  shows: Readonly<Record<number, boolean>>;
}[] = [
  {
    name: "the default (Tablet and smaller)",
    props: {},
    shows: { 320: true, 768: true, 1440: false },
  },
  {
    name: "Mobile",
    props: { phoneMenuOn: "mobile" },
    shows: { 320: true, 768: false, 1440: false },
  },
  {
    name: "Never",
    props: { phoneMenuOn: "never" },
    shows: { 320: false, 768: false, 1440: false },
  },
  {
    name: "All screen sizes",
    props: { phoneMenuOn: "always" },
    shows: { 320: true, 768: true, 1440: true },
  },
];

const pages: Record<string, string> = {};
test.beforeAll(async () => {
  pages.plain = await menuPage();
  pages.noWord = await menuPage({ showMenuWord: false });
  pages.full = await menuPage({ phoneMenuOpens: "full" });
  pages.noSizes = await menuPage({}, undefined, "none");
  for (const choice of CHOICES) {
    pages[choice.name] = await menuPage(choice.props);
  }
  pages.styled = await menuPage(
    {},
    {
      base: {
        base: {
          menuLinkHoverColor: "#c2410c",
          menuDropdownBackground: "#fde68a",
          menuPanelBackground: "#dbeafe",
        },
      },
    }
  );
});

const open = (panel: Locator) =>
  panel.evaluate(element => element.matches(":popover-open"));
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    return (
      element?.getAttribute("aria-label") ?? element?.textContent?.trim() ?? ""
    );
  });

/** The panel once it has finished opening, polled rather than awaited. */
async function settled(panel: Locator): Promise<void> {
  await expect
    .poll(() => panel.evaluate(element => element.getAnimations().length))
    .toBe(0);
}

/** WCAG's contrast ratio between two `rgb()` colours. */
function contrast(a: string, b: string): number {
  const luminance = (colour: string) => {
    const [r, g, bl] = (colour.match(/[\d.]+/g) ?? []).map(Number).map(c => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

for (const engine of ENGINES) {
  for (const javaScriptEnabled of [true, false]) {
    const js = javaScriptEnabled ? "JavaScript on" : "JavaScript off";

    test.describe(`the phone menu in ${engine.name}, ${js}`, () => {
      let browser: Browser | undefined;

      test.beforeAll(async () => {
        // An engine this machine doesn't have is reported as skipped, by
        // name, never as passed: CI installs Chromium only.
        test.skip(
          !existsSync(engine.type.executablePath()),
          `${engine.name} isn't installed here: run \`playwright install ${engine.name}\``
        );
        browser = await engine.type.launch(engine.launch);
      });
      test.afterAll(async () => {
        await browser?.close();
      });

      async function pageWith(
        content: string,
        options: BrowserContextOptions = {}
      ): Promise<Page> {
        if (browser === undefined)
          throw new Error(`${engine.name} never launched`);
        const context = await browser.newContext({
          javaScriptEnabled,
          viewport: { width: 390, height: 800 },
          ...options,
        });
        const page = await context.newPage();
        await page.setContent(content);
        if (!javaScriptEnabled) {
          // The page's one script, a marker the harness adds, never ran.
          expect(
            await page.evaluate(() =>
              document.documentElement.hasAttribute("data-ran")
            )
          ).toBe(false);
        }
        return page;
      }

      const parts = (page: Page) => {
        const nav = page.getByRole("navigation", { name: "Main menu" });
        return {
          nav,
          menuButton: nav.getByRole("button", { name: "Menu", exact: true }),
          close: page.getByRole("button", { name: "Close menu" }),
          panel: page.locator("[data-nx-menu-panel]"),
        };
      };

      for (const choice of CHOICES) {
        test(`"Collapse at" ${choice.name}: "☰" or the links at 320, 768 and 1440px`, async () => {
          for (const width of [320, 768, 1440] as const) {
            const page = await pageWith(pages[choice.name]!, {
              viewport: { width, height: 800 },
            });
            const { nav, menuButton } = parts(page);
            const shows = choice.shows[width];
            await expect(menuButton, `${width}px`).toBeVisible({
              visible: shows,
            });
            await expect(
              nav.getByRole("link", { name: "Home" }),
              `${width}px`
            ).toBeVisible({ visible: !shows });
            await page.context().close();
          }
        });
      }

      test('a site stating no screen sizes: "☰" at 390px, the links at 1280px', async () => {
        // The built-in Tablet and Mobile stand in, so a Menu left at the
        // default shows "☰" on a phone from a new site's first day.
        for (const [width, shows] of [
          [390, true],
          [1280, false],
        ] as const) {
          const page = await pageWith(pages.noSizes!, {
            viewport: { width, height: 800 },
          });
          const { nav, menuButton } = parts(page);
          await expect(menuButton, `${width}px`).toBeVisible({
            visible: shows,
          });
          await expect(
            nav.getByRole("link", { name: "Home" }),
            `${width}px`
          ).toBeVisible({ visible: !shows });
          await page.context().close();
        }
      });

      test('"☰" shows the word Menu, or is named Menu with the word turned off', async () => {
        const page = await pageWith(pages.plain!);
        await expect(parts(page).menuButton).toHaveText("Menu");
        await page.context().close();
        const bare = await pageWith(pages.noWord!);
        const button = parts(bare).menuButton;
        await expect(button).toBeVisible();
        await expect(button).toHaveText("");
        await bare.context().close();
      });

      test("a click opens the panel below the header with the links, folds and Close; the page holds still; Close shuts it", async () => {
        const page = await pageWith(pages.plain!);
        const { menuButton, close, panel } = parts(page);
        await menuButton.click();
        expect(await open(panel)).toBe(true);
        await settled(panel);
        await expect(close).toBeVisible();
        for (const name of ["Home", "Services", "Contact"]) {
          await expect(panel.getByRole("link", { name })).toBeVisible();
        }
        const folds = panel.locator("summary");
        await expect(folds).toHaveText(["More in Services", "About"]);
        await expect(panel.getByRole("link", { name: "Repairs" })).toBeHidden();
        await folds.first().click();
        await expect(
          panel.getByRole("link", { name: "Repairs" })
        ).toBeVisible();
        // On a row of its own, under its toggle, not beside it.
        const fold = (await folds.first().boundingBox())!;
        const repairs = (await panel
          .getByRole("link", { name: "Repairs" })
          .boundingBox())!;
        expect(repairs.y).toBeGreaterThanOrEqual(fold.y + fold.height - 1);
        expect(await open(panel)).toBe(true);
        // Below the header, where the browser has anchor positioning.
        const header = (await page.locator("header").boundingBox())!;
        const box = (await panel.boundingBox())!;
        const anchored = await page.evaluate(() =>
          CSS.supports("anchor-name: --nx-a")
        );
        expect(
          Math.abs(box.y - (anchored ? header.y + header.height : 0))
        ).toBeLessThanOrEqual(2);
        // The page behind doesn't scroll.
        await page.mouse.move(195, 780);
        await page.mouse.wheel(0, 600);
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => scrollY)).toBe(0);
        await close.click();
        expect(await open(panel)).toBe(false);
        // With the panel shut the page scrolls: the control. Wheeled until
        // it moves, since an engine may take a moment to drop the lock.
        await expect
          .poll(async () => {
            await page.mouse.wheel(0, 300);
            return await page.evaluate(() => scrollY);
          })
          .toBeGreaterThan(0);
        await page.context().close();
      });

      test("by keyboard: Enter on ☰ puts focus on Close, Tab walks the panel, Escape and Close return focus to ☰", async () => {
        const page = await pageWith(pages.plain!);
        const { panel } = parts(page);
        await page.keyboard.press(engine.tab);
        expect(await focused(page)).toBe("Riverside Studio");
        await page.keyboard.press(engine.tab);
        expect(await focused(page)).toBe("Menu");
        await page.keyboard.press("Enter");
        expect(await open(panel)).toBe(true);
        expect(await focused(page)).toBe("Close menu");
        const order: string[] = [];
        for (let step = 0; step < 5; step += 1) {
          await page.keyboard.press(engine.tab);
          order.push(await focused(page));
        }
        expect(order).toEqual([
          "Home",
          "Services",
          "More in Services",
          "About",
          "Contact",
        ]);
        await page.keyboard.press("Escape");
        expect(await open(panel)).toBe(false);
        expect(await focused(page)).toBe("Menu");
        await page.keyboard.press(" ");
        expect(await focused(page)).toBe("Close menu");
        await page.keyboard.press("Enter");
        expect(await open(panel)).toBe(false);
        expect(await focused(page)).toBe("Menu");
        await page.context().close();
      });

      test('"Full screen" covers the whole window', async () => {
        const page = await pageWith(pages.full!);
        const { menuButton, panel } = parts(page);
        await menuButton.click();
        await settled(panel);
        const box = (await panel.boundingBox())!;
        expect([box.x, box.y, box.width, box.height].map(Math.round)).toEqual([
          0, 0, 390, 800,
        ]);
        await page.context().close();
      });

      test("with no anchor positioning, the panel opens from the window's top", async () => {
        const page = await pageWith(withoutAnchors(pages.plain!));
        const { menuButton, panel, close } = parts(page);
        await menuButton.click();
        await settled(panel);
        expect(Math.round((await panel.boundingBox())!.y)).toBe(0);
        await expect(close).toBeVisible();
        await page.keyboard.press("Escape");
        expect(await open(panel)).toBe(false);
        await page.context().close();
      });

      test("with no popover, the menu is a plain list: no ☰ and no Close, a column of 44px links, sub-links folded", async () => {
        for (const width of [320, 1440]) {
          const page = await pageWith(withoutPopover(pages.plain!), {
            viewport: { width, height: 800 },
          });
          const { nav } = parts(page);
          await expect(nav.getByRole("button")).toHaveCount(0);
          await expect(nav.locator("summary")).toHaveText([
            "More in Services",
            "About",
          ]);
          const home = (await nav
            .getByRole("link", { name: "Home" })
            .boundingBox())!;
          const contact = (await nav
            .getByRole("link", { name: "Contact" })
            .boundingBox())!;
          if (width === 320) {
            expect(contact.y).toBeGreaterThan(home.y);
            expect(home.height).toBeGreaterThanOrEqual(44);
          }
          // Nothing over the page, and no sideways scroll.
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth
            )
          ).toBe(true);
          await page.context().close();
        }
      });

      test("with reduced motion, the panel opens with no movement", async () => {
        const moving = await pageWith(pages.plain!);
        await parts(moving).menuButton.click();
        expect(
          await parts(moving).panel.evaluate(
            element => element.getAnimations().length
          )
        ).toBeGreaterThan(0);
        await moving.context().close();

        const page = await pageWith(pages.plain!, { reducedMotion: "reduce" });
        const { menuButton, panel } = parts(page);
        await menuButton.click();
        expect(
          await panel.evaluate(element => element.getAnimations().length)
        ).toBe(0);
        await page.context().close();
      });

      for (const colorScheme of ["light", "dark"] as const) {
        test(`a focus ring on every control, 3:1 against its background, in ${colorScheme}`, async ({}, testInfo) => {
          const page = await pageWith(pages.plain!, {
            colorScheme,
            viewport: { width: 1440, height: 800 },
          });
          const { nav } = parts(page);
          for (const control of [
            nav.getByRole("link", { name: "Home" }),
            nav.getByRole("button", { name: "More in Services" }),
            nav.getByRole("button", { name: "About", exact: true }),
          ]) {
            await control.focus();
            const ring = await control.evaluate(element => {
              const style = getComputedStyle(element);
              let back = element as Element | null;
              let background = "rgba(0, 0, 0, 0)";
              while (
                back !== null &&
                /rgba\(.*, 0\)$|transparent/.test(background)
              ) {
                background = getComputedStyle(back).backgroundColor;
                back = back.parentElement;
              }
              return {
                style: style.outlineStyle,
                width: style.outlineWidth,
                colour: style.outlineColor,
                background,
              };
            });
            expect(ring.style).toBe("solid");
            expect(ring.width).toBe("2px");
            expect(
              contrast(ring.colour, ring.background)
            ).toBeGreaterThanOrEqual(3);
          }
          await nav.getByRole("link", { name: "Home" }).focus();
          await page.screenshot({
            path: testInfo.outputPath(
              `${engine.name}-focus-ring-${colorScheme}.png`
            ),
          });
          await page.context().close();
        });
      }

      test("every link, toggle and ☰ is at least 24px each way, and each panel link 44px tall", async () => {
        const wide = await pageWith(pages.plain!, {
          viewport: { width: 1440, height: 800 },
        });
        // Every control drawn at this width: a shut dropdown's links aren't.
        const controls = parts(wide).nav.locator("a:visible, button:visible");
        for (const box of await controls.evaluateAll(elements =>
          elements.map(element => element.getBoundingClientRect().toJSON())
        )) {
          expect(box.width).toBeGreaterThanOrEqual(24);
          expect(box.height).toBeGreaterThanOrEqual(24);
        }
        await wide.context().close();

        const narrow = await pageWith(pages.plain!, {
          viewport: { width: 320, height: 800 },
        });
        const { menuButton, panel } = parts(narrow);
        const button = (await menuButton.boundingBox())!;
        expect(button.width).toBeGreaterThanOrEqual(24);
        expect(button.height).toBeGreaterThanOrEqual(24);
        await menuButton.click();
        await settled(panel);
        for (const box of await panel
          .locator("a:visible, summary")
          .evaluateAll(elements =>
            elements.map(element => element.getBoundingClientRect().toJSON())
          )) {
          expect(box.height).toBeGreaterThanOrEqual(44);
        }
        await narrow.context().close();
      });

      test("a link's hover colour reaches the link under the pointer alone, and the dropdown and panel take theirs in the top layer", async () => {
        const page = await pageWith(pages.styled!, {
          viewport: { width: 1440, height: 800 },
        });
        const { nav } = parts(page);
        const home = nav.getByRole("link", { name: "Home" });
        const contact = nav.getByRole("link", { name: "Contact" });
        const colourOf = (link: Locator) =>
          link.evaluate(element => getComputedStyle(element).color);
        const resting = await colourOf(contact);
        await home.hover();
        expect(await colourOf(home)).toBe("rgb(194, 65, 12)");
        // The menu is hovered too, and its other links don't change.
        expect(await colourOf(contact)).toBe(resting);
        await nav.getByRole("button", { name: "About", exact: true }).click();
        const list = page.locator("ul[popover]").nth(1);
        expect(
          await list.evaluate(element => element.matches(":popover-open"))
        ).toBe(true);
        expect(
          await list.evaluate(
            element => getComputedStyle(element).backgroundColor
          )
        ).toBe("rgb(253, 230, 138)");
        await page.context().close();

        const phone = await pageWith(pages.styled!);
        const { menuButton, panel } = parts(phone);
        await menuButton.click();
        await settled(panel);
        expect(
          await panel.evaluate(
            element => getComputedStyle(element).backgroundColor
          )
        ).toBe("rgb(219, 234, 254)");
        await phone.context().close();
      });

      test("the menu's row keeps the header's text colour on wide screens, and the panel uses the site's text", async () => {
        // A header that sets its own text colour, as a dark header would.
        const coloured = pages.plain!.replace(
          "header[data-nextly-region]{",
          "header[data-nextly-region]{color:rgb(190, 18, 60);"
        );
        const wide = await pageWith(coloured, {
          viewport: { width: 1440, height: 800 },
        });
        const home = parts(wide).nav.getByRole("link", { name: "Home" });
        expect(
          await home.evaluate(element => getComputedStyle(element).color)
        ).toBe("rgb(190, 18, 60)");
        await wide.context().close();

        const narrow = await pageWith(coloured);
        const { menuButton, panel } = parts(narrow);
        await menuButton.click();
        await settled(panel);
        expect(
          await panel
            .getByRole("link", { name: "Home" })
            .evaluate(element => getComputedStyle(element).color)
        ).toBe("rgb(17, 24, 39)");
        await narrow.context().close();
      });

      test("a new menu's dropdown and panel take the site's page colour, in light and dark", async () => {
        for (const [colorScheme, colour] of [
          ["light", "rgb(255, 255, 255)"],
          ["dark", "rgb(11, 15, 25)"],
        ] as const) {
          const page = await pageWith(pages.plain!, { colorScheme });
          const { menuButton, panel } = parts(page);
          await menuButton.click();
          await settled(panel);
          expect(
            await panel.evaluate(
              element => getComputedStyle(element).backgroundColor
            ),
            colorScheme
          ).toBe(colour);
          await page.context().close();
        }
      });

      if (engine.name === "chromium") {
        test('Chromium\'s accessibility tree: "Menu" collapsed then expanded, and "Close menu"', async () => {
          const page = await pageWith(pages.plain!);
          const cdp = await page.context().newCDPSession(page);
          const buttons = async () => {
            const { nodes } = (await cdp.send(
              "Accessibility.getFullAXTree"
            )) as {
              nodes: {
                role?: { value?: string };
                name?: { value?: string };
                ignored?: boolean;
                properties?: { name: string; value: { value?: unknown } }[];
              }[];
            };
            return nodes
              .filter(
                node => node.role?.value === "button" && node.ignored !== true
              )
              .map(node => {
                const expanded = node.properties?.find(
                  property => property.name === "expanded"
                )?.value.value;
                return `${node.name?.value} ${expanded === true ? "expanded" : "collapsed"}`;
              });
          };
          expect(await buttons()).toContain("Menu collapsed");
          await parts(page).menuButton.click();
          const open = await buttons();
          expect(open).toContain("Menu expanded");
          expect(open.some(name => name.startsWith("Close menu"))).toBe(true);
          await page.context().close();
        });
      }
    });
  }
}
