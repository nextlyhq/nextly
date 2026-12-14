/**
 * A Menu's dropdowns in Chromium, Firefox and WebKit, with JavaScript on and
 * off: they open on a click, a tap, or Enter or Space on their toggle and
 * never on a resting pointer; one is open at a time; a click or tap outside
 * and Escape close them, Escape putting focus back on the toggle; the next
 * Tab moves into an open one; each is drawn whole under its item, or, where
 * the browser has no anchor positioning, as a panel near the window's top.
 * A browser with no popover gets the plain list, its sub-links folded.
 *
 * The page is the Menu exactly as the published renderer draws it (its
 * markup, its part styles and its own rules), rendered here in Node and
 * served to each engine as it is, inside a sticky site header. The Menu
 * can't be placed in the playground's editor yet, and a published page
 * would only wrap the same markup. Each engine is launched from the browsers
 * this Playwright release ships. The suite's `test` still signs the file in,
 * as for every spec here, though no page here talks to the server.
 *
 * Two browsers this can't launch are drawn by the same rules with the
 * feature taken out of them, which is what those browsers do with them:
 * - with no anchor positioning (Safari 18), the `@supports` test for it
 *   reads false;
 * - with no popover (Firefox ESR 115), the `@supports` test for it reads
 *   false and the `popover` attributes do nothing (they are removed).
 *
 * Tab in WebKit is Option-Tab (Alt+Tab), which moves between every item as
 * Safari does with "Press Tab to highlight each item" on. Firefox on macOS
 * tabs to links only with the system's keyboard navigation on, so each run
 * sets that pref, which is Firefox's default on Windows and Linux.
 *
 * @module e2e/tests/menu-dropdowns.spec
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

import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";

import { coreBlocks } from "../../packages/blocks-react/src/blocks";
import { menu } from "../../packages/blocks-react/src/blocks/menu";
import {
  ANCHOR_SUPPORT,
  POPOVER_SUPPORT,
} from "../../packages/blocks-react/src/blocks/menu-dropdown";
import { createStandaloneContext } from "../../packages/blocks-react/src/context";
import { PageRenderer } from "../../packages/blocks-react/src/page-renderer";
import { createBlockResolver } from "../../packages/blocks-react/src/resolver";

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
      { id: "plans", label: "Servicing plans", href: "#plans" },
    ],
  },
  {
    id: "about",
    label: "About",
    children: [
      { id: "story", label: "Our story", href: "#story" },
      { id: "team", label: "Team", href: "#team" },
      { id: "careers", label: "Careers", href: "#careers" },
    ],
  },
  { id: "contact", label: "Contact", href: "#contact" },
];

/** The Menu, as the published page draws it. */
async function menuMarkup(links: readonly object[] = LINKS): Promise<string> {
  const stream = await renderToReadableStream(
    createElement(PageRenderer, {
      document: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "main-menu",
            type: "core/menu",
            version: 1,
            props: { links, ariaLabel: "Main menu" },
          },
        ],
      },
      blocks: createBlockResolver([...coreBlocks, menu]),
      context: createStandaloneContext({}),
      // The site's screen sizes, as a host states them: with them the page
      // carries the site sheet, where the menu's part styles and the
      // default tokens they read are.
      styleContext: {
        breakpoints: {
          viewport: [{ id: "base", label: "Desktop" }],
          container: [],
        },
      },
    }),
    {
      onError(error) {
        throw error;
      },
    }
  );
  await stream.allReady;
  return await new Response(stream).text();
}

/** A site page around the menu: a sticky header, and a page long enough to scroll. */
function sitePage(
  markup: string,
  {
    dir = "ltr",
    centred = false,
  }: { dir?: "ltr" | "rtl"; centred?: boolean } = {}
): string {
  return `<!doctype html><html lang="en" dir="${dir}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#fff;color:#1d1c1a}
.site-header>.nx-pb-page{flex:1 1 auto;display:flex;justify-content:${centred ? "center" : "flex-end"}}
.site-header{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.75rem 1.25rem;background:#fff;border-bottom:1px solid #ccc;z-index:10;overflow:hidden}
main{padding:2rem 1.25rem 120rem}
</style></head><body>
<script>document.documentElement.setAttribute("data-ran","")</script>
<header class="site-header"><a href="#top" id="brand">Riverside Studio</a>${markup}</header>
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
    .replaceAll(`@supports ${POPOVER_SUPPORT}`, "@supports (nx-none:0)")
    .replace(/ popover(target)?="[^"]*"/g, "");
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

let html = "";
let markup = "";
/** A menu whose one dropdown holds more links than a window shows. */
let tallMarkup = "";
test.beforeAll(async () => {
  markup = await menuMarkup();
  tallMarkup = await menuMarkup([
    {
      id: "everything",
      label: "Everything",
      children: Array.from({ length: 40 }, (_, at) => ({
        id: `page-${at}`,
        label: `Page ${at + 1}`,
        href: `#page-${at}`,
      })),
    },
  ]);
  html = sitePage(markup);
});

const open = (list: Locator) =>
  list.evaluate(element => element.matches(":popover-open"));
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    return (
      element?.getAttribute("aria-label") ?? element?.textContent?.trim() ?? ""
    );
  });

/**
 * The list once it has finished opening: it fades in and drops into place,
 * so its box is measured after that. Polled rather than awaited in the page,
 * since Firefox with JavaScript off never settles a promise there.
 */
async function settled(list: Locator): Promise<void> {
  await expect
    .poll(() => list.evaluate(element => element.getAnimations().length))
    .toBe(0);
}

/** Whether the box is inside the window and nothing covers it, at nine points. */
async function drawnWhole(page: Page, list: Locator): Promise<boolean> {
  return await list.evaluate(element => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    if (box.left < 0 || box.top < 0) return false;
    if (box.right > innerWidth || box.bottom > innerHeight) return false;
    for (const fx of [0.1, 0.5, 0.9]) {
      for (const fy of [0.1, 0.5, 0.9]) {
        const hit = document.elementFromPoint(
          box.left + box.width * fx,
          box.top + box.height * fy
        );
        if (hit === null || !element.contains(hit)) return false;
      }
    }
    return true;
  });
}

for (const engine of ENGINES) {
  for (const javaScriptEnabled of [true, false]) {
    const js = javaScriptEnabled ? "JavaScript on" : "JavaScript off";

    test.describe(`menu dropdowns in ${engine.name}, ${js}`, () => {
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
        // Launched by the hook above, which skips the group instead.
        if (browser === undefined)
          throw new Error(`${engine.name} never launched`);
        const context = await browser.newContext({
          javaScriptEnabled,
          viewport: { width: 1280, height: 800 },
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
          services: nav.getByRole("link", { name: "Services", exact: true }),
          arrow: nav.getByRole("button", { name: "More in Services" }),
          about: nav.getByRole("button", { name: "About", exact: true }),
          servicesList: page.locator("ul[popover]").nth(0),
          aboutList: page.locator("ul[popover]").nth(1),
        };
      };

      test("a resting pointer opens nothing; a click opens and a second click closes", async () => {
        const page = await pageWith(html);
        const { services, arrow, about, servicesList, aboutList } = parts(page);
        for (const target of [about, arrow, services]) {
          await target.hover();
          await page.waitForTimeout(1000);
        }
        expect(await open(servicesList)).toBe(false);
        expect(await open(aboutList)).toBe(false);
        await about.click();
        expect(await open(aboutList)).toBe(true);
        await about.click();
        expect(await open(aboutList)).toBe(false);
        await arrow.click();
        expect(await open(servicesList)).toBe(true);
        // The top link itself is a link, not the toggle.
        expect(await services.getAttribute("href")).toBe("#services");
        await page.context().close();
      });

      test("one is open at a time, and a click outside closes it", async () => {
        const page = await pageWith(html);
        const { arrow, about, servicesList, aboutList } = parts(page);
        // By keyboard first, so nothing but the opening closes the other:
        // a pointer on About would also be a click outside Services.
        await arrow.focus();
        await page.keyboard.press(" ");
        expect(await open(servicesList)).toBe(true);
        await about.focus();
        await page.keyboard.press("Enter");
        expect(await open(servicesList)).toBe(false);
        expect(await open(aboutList)).toBe(true);
        await page.keyboard.press("Escape");
        await arrow.click();
        await about.click();
        expect(await open(servicesList)).toBe(false);
        expect(await open(aboutList)).toBe(true);
        await page.mouse.click(640, 600);
        expect(await open(aboutList)).toBe(false);
        await page.context().close();
      });

      test("a tap opens one, and a tap outside closes it", async () => {
        const page = await pageWith(html, { hasTouch: true });
        const { arrow, about, servicesList, aboutList } = parts(page);
        await about.tap();
        expect(await open(aboutList)).toBe(true);
        await page.touchscreen.tap(640, 600);
        expect(await open(aboutList)).toBe(false);
        await arrow.tap();
        expect(await open(servicesList)).toBe(true);
        await page.touchscreen.tap(640, 600);
        expect(await open(servicesList)).toBe(false);
        await page.context().close();
      });

      test("by keyboard: Tab order, Enter and Space keep focus, Tab moves in, Escape returns focus", async () => {
        const page = await pageWith(html);
        const { servicesList, aboutList } = parts(page);
        const order: string[] = [];
        for (let step = 0; step < 6; step += 1) {
          await page.keyboard.press(engine.tab);
          order.push(await focused(page));
        }
        expect(order).toEqual([
          "Riverside Studio",
          "Home",
          "Services",
          "More in Services",
          "About",
          "Contact",
        ]);
        // Shift+Tab walks it back.
        await page.keyboard.press(`Shift+${engine.tab}`);
        expect(await focused(page)).toBe("About");

        await page.keyboard.press("Enter");
        expect(await open(aboutList)).toBe(true);
        expect(await focused(page)).toBe("About");
        await page.keyboard.press(engine.tab);
        expect(await focused(page)).toBe("Our story");
        await page.keyboard.press("Escape");
        expect(await open(aboutList)).toBe(false);
        expect(await focused(page)).toBe("About");

        await page.keyboard.press(" ");
        expect(await open(aboutList)).toBe(true);
        expect(await focused(page)).toBe("About");
        await page.keyboard.press(" ");
        expect(await open(aboutList)).toBe(false);

        await page.keyboard.press(`Shift+${engine.tab}`);
        expect(await focused(page)).toBe("More in Services");
        await page.keyboard.press(" ");
        expect(await open(servicesList)).toBe(true);
        expect(await focused(page)).toBe("More in Services");
        // Into it, through it, and on past its last link.
        const inside: string[] = [];
        for (let step = 0; step < 4; step += 1) {
          await page.keyboard.press(engine.tab);
          inside.push(await focused(page));
        }
        expect(inside).toEqual([
          "Repairs",
          "Parts",
          "Servicing plans",
          "About",
        ]);
        await page.keyboard.press(`Shift+${engine.tab}`);
        await page.keyboard.press(`Shift+${engine.tab}`);
        expect(await focused(page)).toBe("Parts");
        await page.keyboard.press("Escape");
        expect(await open(servicesList)).toBe(false);
        expect(await focused(page)).toBe("More in Services");
        await page.context().close();
      });

      test("each toggle is named, and its list is drawn whole under its item, over the header", async () => {
        const page = await pageWith(html);
        const { nav, arrow, about, servicesList, aboutList } = parts(page);
        // Names as a screen reader hears them (the expanded state is the
        // browser's, from popovertarget: read from Chromium's tree below).
        await expect(arrow).toHaveCount(1);
        await expect(about).toHaveCount(1);
        await expect(nav.getByRole("button")).toHaveCount(2);
        for (const [toggle, list] of [
          [arrow, servicesList],
          [about, aboutList],
        ] as const) {
          await toggle.click();
          await settled(list);
          expect(await drawnWhole(page, list)).toBe(true);
          const item = (await toggle.locator("xpath=..").boundingBox())!;
          const box = (await list.boundingBox())!;
          // Under its item, lined up with its start, or with its end where
          // the window's edge is near (the list flips).
          expect(box.y - (item.y + item.height)).toBeGreaterThanOrEqual(0);
          expect(box.y - (item.y + item.height)).toBeLessThanOrEqual(12);
          expect(
            Math.min(
              Math.abs(box.x - item.x),
              Math.abs(box.x + box.width - (item.x + item.width))
            )
          ).toBeLessThanOrEqual(1);
          await page.keyboard.press("Escape");
        }
        await page.context().close();
      });

      test("with room on both sides, a list lines up with its item's start, left to right and right to left", async () => {
        for (const dir of ["ltr", "rtl"] as const) {
          const page = await pageWith(sitePage(markup, { dir, centred: true }));
          const { arrow, about, servicesList, aboutList } = parts(page);
          for (const [toggle, list] of [
            [arrow, servicesList],
            [about, aboutList],
          ] as const) {
            await toggle.click();
            await settled(list);
            const item = (await toggle.locator("xpath=..").boundingBox())!;
            const box = (await list.boundingBox())!;
            const offset =
              dir === "ltr"
                ? box.x - item.x
                : box.x + box.width - (item.x + item.width);
            expect(Math.abs(offset), `${dir}: start edges`).toBeLessThanOrEqual(
              1
            );
            await page.keyboard.press("Escape");
          }
          await page.context().close();
        }
      });

      test("with no anchor positioning, a list opens as a panel near the window's top, fully on screen", async () => {
        const page = await pageWith(withoutAnchors(html));
        const { arrow, about, servicesList, aboutList } = parts(page);
        for (const [toggle, list] of [
          [arrow, servicesList],
          [about, aboutList],
        ] as const) {
          await toggle.click();
          expect(await open(list)).toBe(true);
          await settled(list);
          expect(await drawnWhole(page, list)).toBe(true);
          const box = (await list.boundingBox())!;
          expect(Math.round(box.y)).toBe(72);
          // Still usable: its links are links, and Escape closes it.
          await expect(list.getByRole("link")).toHaveCount(3);
          await page.keyboard.press("Escape");
          expect(await open(list)).toBe(false);
        }
        // A small window: still whole, scrolling inside.
        await page.setViewportSize({ width: 320, height: 200 });
        await about.click();
        await settled(aboutList);
        expect(await drawnWhole(page, aboutList)).toBe(true);
        await page.context().close();
      });

      test("with no popover, the menu is a plain list: no toggles, sub-links folded under their link", async () => {
        const page = await pageWith(withoutPopover(html));
        const { nav } = parts(page);
        await expect(nav.getByRole("button")).toHaveCount(0);
        const folds = nav.locator("summary");
        await expect(folds).toHaveText(["More in Services", "About"]);
        await expect(nav.getByRole("link", { name: "Repairs" })).toBeHidden();
        // Every link by Tab, opening each fold with Enter as it is reached.
        const order: string[] = [];
        for (let step = 0; step < 12; step += 1) {
          await page.keyboard.press(engine.tab);
          const name = await focused(page);
          order.push(name);
          if (name === "More in Services" || name === "About") {
            await page.keyboard.press("Enter");
          }
        }
        expect(order).toEqual([
          "Riverside Studio",
          "Home",
          "Services",
          "More in Services",
          "Repairs",
          "Parts",
          "Servicing plans",
          "About",
          "Our story",
          "Team",
          "Careers",
          "Contact",
        ]);
        // Each list is drawn below its parent, in the page's flow, indented.
        for (const [summary, first] of [
          ["More in Services", "Repairs"],
          ["About", "Our story"],
        ]) {
          const parent = (await nav
            .locator("summary", { hasText: summary })
            .boundingBox())!;
          const link = (await nav
            .getByRole("link", { name: first })
            .boundingBox())!;
          expect(link.y).toBeGreaterThan(parent.y + parent.height - 1);
          expect(
            await nav
              .getByRole("link", { name: first })
              .evaluate(
                element => getComputedStyle(element.closest("ul")!).position
              )
          ).toBe("static");
        }
        await page.context().close();
      });

      test("a list taller than the room above and below its item stays in the window, and scrolls to its last link", async () => {
        // The header low in a short window: neither below nor above fits.
        const page = await pageWith(
          sitePage(tallMarkup).replace(
            "<body>",
            '<body style="padding-top:160px">'
          ),
          { viewport: { width: 1280, height: 600 } }
        );
        const toggle = page.getByRole("button", { name: "Everything" });
        const list = page.locator("ul[popover]");
        await toggle.click();
        await settled(list);
        expect(await drawnWhole(page, list)).toBe(true);
        const last = list.getByRole("link", { name: "Page 40" });
        await list.evaluate(element => {
          element.scrollTop = element.scrollHeight;
        });
        const box = (await last.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(600);
        await page.context().close();
      });

      test("with reduced motion, a list opens and closes with no movement", async () => {
        // The control: without it, opening one moves.
        const moving = await pageWith(html);
        const shown = parts(moving);
        await shown.about.click();
        expect(
          await shown.aboutList.evaluate(
            element => element.getAnimations().length
          )
        ).toBeGreaterThan(0);
        await moving.context().close();

        const page = await pageWith(html, { reducedMotion: "reduce" });
        const { about, aboutList } = parts(page);
        await about.click();
        expect(
          await aboutList.evaluate(element => element.getAnimations().length)
        ).toBe(0);
        await about.click();
        expect(
          await aboutList.evaluate(element => element.getAnimations().length)
        ).toBe(0);
        await page.context().close();
      });

      if (engine.name === "chromium") {
        test("Chromium's accessibility tree: each toggle's name, and collapsed then expanded", async () => {
          const page = await pageWith(html);
          const { about } = parts(page);
          const cdp = await page.context().newCDPSession(page);
          const states = async () => {
            const { nodes } = (await cdp.send(
              "Accessibility.getFullAXTree"
            )) as {
              nodes: {
                role?: { value?: string };
                name?: { value?: string };
                properties?: { name: string; value: { value?: unknown } }[];
              }[];
            };
            return nodes
              .filter(node => node.role?.value === "button")
              .map(node => {
                const expanded = node.properties?.find(
                  property => property.name === "expanded"
                )?.value.value;
                return `${node.name?.value} ${expanded === true ? "expanded" : "collapsed"}`;
              });
          };
          expect(await states()).toEqual([
            "More in Services collapsed",
            "About collapsed",
          ]);
          await about.click();
          expect(await states()).toEqual([
            "More in Services collapsed",
            "About expanded",
          ]);
          await page.context().close();
        });
      }
    });
  }
}
