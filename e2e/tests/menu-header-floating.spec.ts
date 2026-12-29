/**
 * A Menu in a site header that floats, sticks or cuts off what overflows
 * it, in Chromium, Firefox and WebKit: an open dropdown and the open phone
 * panel are drawn above the page's content and fully on screen.
 *
 * Each page is drawn by the published renderer exactly as a site draws a
 * Layout's header (its markup, its blocks' compiled styles, the Menu's own
 * rules and the site's sheet), rendered here in Node and served to each
 * engine as it is. The header's position and its cut-off corners are the
 * blocks' own settings (Position, Corners, "Cut off"), never this file's
 * CSS. Under the header, the page's hero is a positioned block stacked
 * above the page, as content that would cover a dropdown drawn in the
 * header's own layer.
 *
 * The headers:
 * - Sticky, at the page's top and 600px down the page, alone and under a
 *   notice;
 * - Fixed, after scrolling 600px down the page;
 * - a Fixed bar inside a plain block of the header, after scrolling;
 * - Absolute over the hero: the floating header (`e2e/fixtures/floating-
 *   header`), a rounded bar that cuts off what overflows it, 16px from the
 *   window's edges;
 * - in the page's flow, a rounded bar that cuts off what overflows it.
 *
 * What "fully visible" is read as, from each part's box against the window:
 * - the box lies inside the window;
 * - at the middle of each link in it, and of "Close", the browser hits that
 *   link (`elementFromPoint`): nothing (not the hero, not the bar's cut
 *   edge) is drawn over it;
 * - a dropdown reaches past the bar that would cut it, and the panel starts
 *   under the bar, never above the window's top.
 *
 * A Sticky bar, read 600px down the page, holds at the window's top, and one
 * under a notice holds there while the notice scrolls away. In Chromium, the
 * only engine whose own accessibility tree Playwright reads, the header is
 * still the page's banner, holding the menu.
 *
 * @module e2e/tests/menu-header-floating.spec
 */
import {
  chromium,
  expect,
  firefox,
  webkit,
  type Browser,
  type BrowserType,
  type Locator,
  type Page,
} from "@playwright/test";
import { existsSync } from "node:fs";

import { Fragment, createElement } from "react";
import { prerender } from "react-dom/static";

import { coreBlocks } from "../../packages/blocks-react/src/blocks";
import { menu } from "../../packages/blocks-react/src/blocks/menu";
import { createStandaloneContext } from "../../packages/blocks-react/src/context";
import { drawWithRegions } from "../../packages/blocks-react/src/page-read-stages";
import { createBlockResolver } from "../../packages/blocks-react/src/resolver";
import {
  floatingHeaderNodes,
  heroNodes,
  type FloatingHeaderLink,
} from "../fixtures/floating-header/floating-header";

import { test } from "./support/test";

const LINKS: readonly FloatingHeaderLink[] = [
  { id: "home", label: "Home", href: "#top" },
  {
    id: "machines",
    label: "Machines",
    href: "#machines",
    children: [
      { id: "tractors", label: "Tractors", href: "#tractors" },
      { id: "harvesters", label: "Harvesters", href: "#harvesters" },
      { id: "balers", label: "Balers", href: "#balers" },
      { id: "sprayers", label: "Sprayers", href: "#sprayers" },
    ],
  },
  { id: "dealers", label: "Find a dealer", href: "#dealers" },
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

const styled = (base: Record<string, unknown>) => ({ base: { base } });

/** A white bar holding the site's name and the Menu, with these styles. */
function bar(styles: Record<string, unknown>): object[] {
  return [
    {
      id: "bar",
      type: "core/box",
      version: 1,
      props: { as: "div", contained: false },
      styles: styled({
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        padding: {
          blockStart: "12px",
          blockEnd: "12px",
          inlineStart: "20px",
          inlineEnd: "20px",
        },
        backgroundColor: "#ffffff",
        color: "#111827",
        ...styles,
      }),
      slots: {
        children: [
          {
            id: "brand",
            type: "core/text",
            version: 1,
            props: { text: "Riverside" },
          },
          {
            id: "main-menu",
            type: "core/menu",
            version: 1,
            props: { links: LINKS },
          },
        ],
      },
    },
  ];
}

interface Header {
  readonly name: string;
  readonly nodes: object[];
  /** How far down the page it is read. */
  readonly scroll: number;
  /**
   * Firefox reads a named anchor where it would be with the page unscrolled,
   * so a panel under a Fixed bar inside a block that scrolls away opens
   * where that block's bottom was: never over the bar, but a gap below it.
   */
  readonly firefoxGap?: true;
  /** Where the bar holds, read after scrolling, from the window's top. */
  readonly holdsAt?: number;
  /** Whether the bar is rounded and cuts off what overflows it. */
  readonly clips?: true;
}

const HEADERS: readonly Header[] = [
  {
    name: "a Sticky header at the page's top",
    nodes: bar({
      position: { type: "sticky", inset: { blockStart: "0" }, zIndex: 10 },
    }),
    scroll: 0,
  },
  {
    name: "a Sticky header, 600px down the page",
    nodes: bar({
      position: { type: "sticky", inset: { blockStart: "0" }, zIndex: 10 },
    }),
    scroll: 600,
    holdsAt: 0,
  },
  {
    name: "a Sticky bar under a notice, 600px down the page",
    nodes: [
      {
        id: "notice",
        type: "core/text",
        version: 1,
        props: { text: "Free delivery this week" },
      },
      ...bar({
        position: { type: "sticky", inset: { blockStart: "0" }, zIndex: 10 },
      }),
    ],
    scroll: 600,
    holdsAt: 0,
  },
  {
    name: "a Fixed header, 600px down the page",
    nodes: bar({
      position: {
        type: "fixed",
        inset: { blockStart: "0", inlineStart: "0", inlineEnd: "0" },
        zIndex: 10,
      },
    }),
    scroll: 600,
  },
  {
    name: "a Fixed bar inside a plain header block, 600px down the page",
    nodes: [
      {
        id: "wrapper",
        type: "core/section",
        version: 1,
        props: { as: "section", contained: false },
        slots: {
          children: bar({
            position: {
              type: "fixed",
              inset: { blockStart: "0", inlineStart: "0", inlineEnd: "0" },
              zIndex: 10,
            },
          }),
        },
      },
    ],
    scroll: 600,
    firefoxGap: true,
  },
  {
    name: "an Absolute header floating over the hero, rounded and cutting off what overflows it",
    nodes: floatingHeaderNodes(LINKS),
    scroll: 0,
    clips: true,
  },
  {
    name: "a rounded header in the page's flow that cuts off what overflows it",
    nodes: bar({ borderRadius: "16px", overflow: "hidden" }),
    scroll: 0,
    clips: true,
  },
];

const blockDocument = (nodes: object[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes,
});

/**
 * The page: the header's region holding `nodes`, then the hero, stacked
 * above the page (positioned, with a z-index), then a long page to scroll.
 */
async function sitePage(nodes: object[]): Promise<string> {
  const shared = {
    blocks: createBlockResolver([...coreBlocks, menu]),
    context: createStandaloneContext({}),
    styleContext: { breakpoints: SIZES },
  };
  const [hero] = heroNodes("Machines that work as hard as you") as [
    Record<string, unknown>,
  ];
  const page = blockDocument([
    {
      ...hero,
      styles: styled({
        ...(hero.styles as { base: { base: Record<string, unknown> } }).base
          .base,
        position: { type: "relative", zIndex: 5 },
      }),
    },
    {
      id: "rest",
      type: "core/box",
      version: 1,
      props: { as: "div", contained: true },
      styles: styled({
        minHeight: "3000px",
        position: { type: "relative", zIndex: 5 },
        backgroundColor: "#f1f5f9",
      }),
      slots: {
        children: [
          {
            id: "rest-text",
            type: "core/text",
            version: 1,
            props: { text: "The rest of the page." },
          },
        ],
      },
    },
  ]);
  const { prelude } = await prerender(
    createElement(
      Fragment,
      null,
      ...drawWithRegions({
        regions: [
          {
            region: { area: "header", componentId: "site-header" },
            document: blockDocument(nodes) as never,
            prepared: null,
          },
        ],
        content: { page: { ...shared, document: page as never } },
        shared,
        siteStyles: undefined,
        definitions: new Map(),
      })
    ),
    {
      onError(error) {
        throw error;
      },
    }
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif}</style></head><body>
${await new Response(prelude).text()}
</body></html>`;
}

const ENGINES: readonly {
  name: string;
  type: BrowserType;
}[] = [
  { name: "chromium", type: chromium },
  { name: "firefox", type: firefox },
  { name: "webkit", type: webkit },
];

/** A Sticky bar whose Menu slides in from the right as the page loads. */
const SLIDING: Header = {
  name: "a Sticky bar whose menu slides in",
  nodes: [
    {
      id: "bar",
      type: "core/box",
      version: 1,
      props: { as: "div", contained: false },
      styles: styled({
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        padding: {
          blockStart: "12px",
          blockEnd: "12px",
          inlineStart: "20px",
          inlineEnd: "20px",
        },
        backgroundColor: "#ffffff",
        position: { type: "sticky", inset: { blockStart: "0" }, zIndex: 10 },
      }),
      slots: {
        children: [
          {
            id: "brand",
            type: "core/text",
            version: 1,
            props: { text: "Riverside" },
          },
          {
            id: "main-menu",
            type: "core/menu",
            version: 1,
            props: { links: LINKS },
            styles: styled({
              appear: {
                effect: "slide-in-right",
                start: "load",
                duration: 4000,
              },
            }),
          },
        ],
      },
    },
  ],
  scroll: 0,
};

const pages = new Map<string, string>();
test.beforeAll(async () => {
  for (const header of [...HEADERS, SLIDING]) {
    pages.set(header.name, await sitePage(header.nodes));
  }
});

/** The window's size, as each test opens it. */
const WIDE = { width: 1440, height: 800 };
const NARROW = { width: 390, height: 800 };

type Box = { x: number; y: number; width: number; height: number };

/** The part's box, once it has finished opening. */
async function settledBox(part: Locator): Promise<Box> {
  await expect
    .poll(() => part.evaluate(element => element.getAnimations().length))
    .toBe(0);
  const box = await part.boundingBox();
  if (box === null) throw new Error("the part isn't drawn");
  return box;
}

/** That `box` lies inside a window of `size`, to the pixel. */
function expectInWindow(
  box: Box,
  size: { width: number; height: number },
  what: string
): void {
  expect(box.x, `${what}: left edge`).toBeGreaterThanOrEqual(-0.5);
  expect(box.y, `${what}: top edge`).toBeGreaterThanOrEqual(-0.5);
  expect(box.x + box.width, `${what}: right edge`).toBeLessThanOrEqual(
    size.width + 0.5
  );
  expect(box.y + box.height, `${what}: bottom edge`).toBeLessThanOrEqual(
    size.height + 0.5
  );
}

/**
 * That each control's middle is hit by the browser on that control itself:
 * drawn, on screen, and with nothing over it.
 */
async function expectReachable(page: Page, controls: Locator): Promise<void> {
  expect(await controls.count(), "controls to read").toBeGreaterThan(0);
  for (const control of await controls.all()) {
    const name = (await control.textContent())?.trim() ?? "";
    // As a visitor would, scrolling a part that scrolls inside itself.
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    expect(box, `${name} is drawn`).not.toBeNull();
    const hit = await control.evaluate(
      (element, [x, y]) => {
        const top = document.elementFromPoint(x!, y!);
        return top !== null && (top === element || element.contains(top));
      },
      [box!.x + box!.width / 2, box!.y + box!.height / 2]
    );
    expect(hit, `${name} is the topmost element at its middle`).toBe(true);
  }
}

/**
 * The bottom of the header's bar: the block the menu sits in, which is where
 * a Sticky, Fixed or Absolute header is drawn, whichever block of the header
 * is the positioned one.
 */
async function barTop(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      document
        .querySelector("header[data-nextly-region] nav")
        ?.parentElement?.getBoundingClientRect().top ?? Number.NaN
  );
}

async function barBottom(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      document
        .querySelector("header[data-nextly-region] nav")
        ?.parentElement?.getBoundingClientRect().bottom ?? Number.NaN
  );
}

for (const engine of ENGINES) {
  test.describe(`a Menu in a floating site header, in ${engine.name}`, () => {
    let browser: Browser | undefined;

    test.beforeAll(async () => {
      // An engine this machine doesn't have is reported as skipped, by
      // name, never as passed: CI installs Chromium only.
      test.skip(
        !existsSync(engine.type.executablePath()),
        `${engine.name} isn't installed here: run \`playwright install ${engine.name}\``
      );
      browser = await engine.type.launch();
    });
    test.afterAll(async () => {
      await browser?.close();
    });

    async function open(
      header: Header,
      viewport: { width: number; height: number }
    ): Promise<Page> {
      if (browser === undefined)
        throw new Error(`${engine.name} never launched`);
      const page = await (await browser.newContext({ viewport })).newPage();
      await page.setContent(pages.get(header.name)!);
      if (header.scroll > 0) {
        await page.evaluate(by => window.scrollTo(0, by), header.scroll);
        await expect
          .poll(() => page.evaluate(() => scrollY))
          .toBe(header.scroll);
      }
      return page;
    }

    for (const header of HEADERS) {
      test(`${header.name}: an open dropdown is fully visible above the page`, async () => {
        const page = await open(header, WIDE);
        const nav = page.getByRole("navigation", { name: "Main menu" });
        // CONTROL: the header is on screen where the test reads it.
        const toggle = nav.getByRole("button", { name: "More in Machines" });
        await expect(toggle).toBeInViewport();
        if (header.holdsAt !== undefined) {
          // Held at the top while the page moved on under it.
          expect(Math.round(await barTop(page))).toBe(header.holdsAt);
        }
        if (header.clips) {
          // CONTROL: the bar is rounded and cuts off what overflows it.
          expect(
            await nav.evaluate(element => {
              const look = getComputedStyle(element.parentElement!);
              return [look.overflow, look.borderTopLeftRadius !== "0px"];
            })
          ).toEqual(["hidden", true]);
        }
        await toggle.click();
        const dropdown = nav.locator("[data-nx-menu-dropdown]");
        await expect(dropdown).toBeVisible();
        const box = await settledBox(dropdown);
        expectInWindow(box, WIDE, "the dropdown");
        // Below its item, and past the bar that would cut it off.
        const item = (await toggle.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(item.y + item.height - 1);
        expect(box.y + box.height).toBeGreaterThan(await barBottom(page));
        await expectReachable(page, dropdown.getByRole("link"));
        await page.context().close();
      });

      test(`${header.name}: the open phone panel is fully visible, under the header`, async () => {
        const page = await open(header, NARROW);
        const nav = page.getByRole("navigation", { name: "Main menu" });
        const menuButton = nav.getByRole("button", {
          name: "Menu",
          exact: true,
        });
        await expect(menuButton).toBeInViewport();
        // Pressed where it is drawn: the bar's cut edge or the hero over it
        // would take the press instead.
        await expectReachable(page, menuButton);
        await menuButton.click();
        const panel = nav.locator("[data-nx-menu-panel]");
        await expect(panel).toBeVisible();
        const box = await settledBox(panel);
        expectInWindow(box, NARROW, "the panel");
        // Under the bar: not over it, and not under the window's top where
        // the bar has moved on from the landmark.
        const anchored = await page.evaluate(() =>
          CSS.supports("anchor-name: --nx-a")
        );
        if (anchored) {
          const under = await barBottom(page);
          expect(box.y, "not over the bar").toBeGreaterThanOrEqual(under - 1);
          if (!(header.firefoxGap && engine.name === "firefox")) {
            expect(box.y, "right under the bar").toBeLessThanOrEqual(under + 1);
          }
        }
        await expectReachable(
          page,
          panel.getByRole("button", { name: "Close menu" })
        );
        await expectReachable(page, panel.getByRole("link"));
        // A link deeper in, inside its fold, too.
        await panel.locator("summary").first().click();
        await expectReachable(
          page,
          panel.getByRole("link", { name: "Sprayers" })
        );
        await page.context().close();
      });
    }

    test("a Sticky bar whose menu slides in never widens the page while it slides, and still holds at the top", async () => {
      const page = await open(SLIDING, NARROW);
      // CONTROL: the slide is running.
      expect(
        await page.evaluate(() => document.getAnimations().length)
      ).toBeGreaterThan(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        )
      ).toBeLessThanOrEqual(0);
      await page.evaluate(() => window.scrollTo(0, 600));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(600);
      expect(Math.round(await barTop(page))).toBe(0);
      await page.context().close();
    });

    test("a header holding a Sticky bar is still the page's banner, holding the menu, in the browser's own accessibility tree", async () => {
      // Only Chromium's own tree is readable from Playwright (through the
      // DevTools protocol); a person checks VoiceOver in Safari.
      test.skip(engine.name !== "chromium", "reads Chromium's own tree");
      for (const header of HEADERS.filter(each => each.holdsAt !== undefined)) {
        const page = await open(header, WIDE);
        // CONTROL: the landmark takes no box of its own here.
        expect(
          await page.evaluate(
            () =>
              getComputedStyle(
                document.querySelector("header[data-nextly-region]")!
              ).display
          )
        ).toBe("contents");
        const session = await page.context().newCDPSession(page);
        const { nodes } = (await session.send(
          "Accessibility.getFullAXTree"
        )) as {
          nodes: {
            nodeId: string;
            parentId?: string;
            ignored?: boolean;
            role?: { value?: string };
            name?: { value?: string };
          }[];
        };
        const byId = new Map(nodes.map(node => [node.nodeId, node]));
        const banners = nodes.filter(
          node => !node.ignored && node.role?.value === "banner"
        );
        expect(banners, header.name).toHaveLength(1);
        const menu = nodes.find(
          node =>
            !node.ignored &&
            node.role?.value === "navigation" &&
            node.name?.value === "Main menu"
        );
        expect(menu, `${header.name}: the menu`).toBeDefined();
        let at = menu?.parentId;
        const above: string[] = [];
        while (at !== undefined) {
          const node = byId.get(at);
          above.push(node?.role?.value ?? "");
          at = node?.parentId;
        }
        expect(above, `${header.name}: the menu inside the banner`).toContain(
          "banner"
        );
        await page.context().close();
      }
    });
  });
}
