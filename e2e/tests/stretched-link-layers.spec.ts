/**
 * A linked Box or Card whose blocks have a Position, an overlap order or an
 * effect of their own, pressed with the mouse in Chromium, Firefox and WebKit.
 *
 * Each of those draws a block over the container's own link, so a press on it
 * has to reach the link all the same, while a button, a link in text, an
 * enlarging picture and an inner linked box keep the press for themselves,
 * however deep in positioned blocks they sit.
 *
 * The page is drawn by the published renderer, in Node, and served to each
 * engine as it is, so what is pressed is the published page's own markup and
 * stylesheet. `stretched-links.spec.ts` presses the same parts on a page the
 * server publishes.
 *
 * @module e2e/tests/stretched-link-layers.spec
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

import { createElement } from "react";
import { prerender } from "react-dom/static";

import { coreBlocks } from "../../packages/blocks-react/src/blocks";
import { createStandaloneContext } from "../../packages/blocks-react/src/context";
import { PageRenderer } from "../../packages/blocks-react/src/page-renderer";
import { createBlockResolver } from "../../packages/blocks-react/src/resolver";

import { test } from "./support/test";

type Styles = Record<string, unknown>;

const node = (
  id: string,
  type: string,
  props: Record<string, unknown>,
  styles?: Styles,
  children: unknown[] = []
) => ({
  id,
  type: `core/${type}`,
  version: 1,
  props,
  ...(styles === undefined ? {} : { styles: { base: { base: styles } } }),
  ...(children.length === 0 ? {} : { slots: { children } }),
});

/** A Position, with an overlap order where one is given. */
const at = (type: string, zIndex?: number): Styles => ({
  position: { type, ...(zIndex === undefined ? {} : { zIndex }) },
});

/** The picture every Image shows: a plain 300 by 150 rectangle. */
const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><rect width="300" height="150" fill="#47a"/></svg>';
const picture = (id: string, alt: string, styles?: Styles, props = {}) =>
  node(id, "image", { mediaId: "photo", alt, ...props }, styles);

const DOCUMENT = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    node("card", "box", { link: "#card" }, undefined, [
      picture("photo", "A positioned picture", at("relative")),
      node(
        "title",
        "heading",
        { text: "A raised title", level: "h2" },
        at("relative", 5)
      ),
      node("plain", "text", { text: "Plain words" }),
      node("dim", "box", {}, { opacity: 0.9 }, [
        node("dim-words", "text", { text: "Dimmed words" }),
      ]),
      node("raised", "box", {}, at("relative", 3), [
        node("raised-words", "text", { text: "Raised words" }),
        node("go", "button", { label: "Its own button", href: "#button" }),
        picture("zoom", "Plan chart", undefined, { whenClicked: "enlarge" }),
        node("inner", "box", { link: "#inner" }, at("relative", 2), [
          node(
            "inner-words",
            "text",
            { text: "Inner words" },
            at("relative", 9)
          ),
        ]),
      ]),
    ]),
  ],
};

let html = "";
test.beforeAll(async () => {
  const { prelude } = await prerender(
    createElement(PageRenderer, {
      document: DOCUMENT as never,
      blocks: createBlockResolver(coreBlocks as never),
      context: createStandaloneContext({
        resolveMedia: async () => ({
          url: "/photo.svg",
          width: 300,
          height: 150,
          alt: "",
        }),
      }),
      // With its screen sizes stated, the page carries its blocks' styles.
      styleContext: {
        breakpoints: {
          viewport: [{ id: "base", label: "Desktop" }],
          container: [],
        },
      },
    })
  );
  html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif}
#menu{position:absolute;z-index:1;top:0;left:0;width:60px;height:40px;background:#fc0}</style>
</head><body>${await new Response(prelude).text()}<a id="menu" href="#menu">Menu</a></body></html>`;
});

/** Press the middle of an element, whatever is drawn over it there. */
async function press(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) throw new Error("[e2e] nothing to press on");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Press an element and read where the page went: the link's `#` address. */
async function leadsTo(page: Page, target: Locator): Promise<string> {
  await page.evaluate(() => {
    window.location.hash = "";
  });
  await press(page, target);
  return page.evaluate(() => window.location.hash);
}

const ENGINES: readonly { name: string; type: BrowserType }[] = [
  { name: "chromium", type: chromium },
  { name: "firefox", type: firefox },
  { name: "webkit", type: webkit },
];

for (const engine of ENGINES) {
  test.describe(`a linked box over positioned blocks in ${engine.name}`, () => {
    let browser: Browser | undefined;
    let page: Page;

    test.beforeAll(async () => {
      // An engine this machine doesn't have is reported as skipped, by name,
      // never as passed: CI installs Chromium only.
      test.skip(
        !existsSync(engine.type.executablePath()),
        `${engine.name} isn't installed here: run \`playwright install ${engine.name}\``
      );
      browser = await engine.type.launch();
    });
    test.afterAll(async () => {
      await browser?.close();
    });
    test.beforeEach(async () => {
      if (browser === undefined)
        throw new Error(`${engine.name} never launched`);
      page = await browser.newPage({ viewport: { width: 800, height: 1200 } });
      // An address of its own, so a `#` link moves within the page.
      await page.route("http://page.test/", route =>
        route.fulfill({ contentType: "text/html", body: html })
      );
      await page.route("http://page.test/photo.svg", route =>
        route.fulfill({ contentType: "image/svg+xml", body: PICTURE })
      );
      await page.goto("http://page.test/");
    });
    test.afterEach(async () => {
      await page.close();
    });

    test("opens the box's link from every block that is not a control", async () => {
      // The premise: these blocks keep the order the author gave them.
      const raised = page.getByRole("heading", { name: "A raised title" });
      const order = await raised.evaluate(element => {
        const style = getComputedStyle(element);
        return `${style.position} ${style.zIndex}`;
      });
      expect(order).toBe("relative 5");
      for (const target of [
        page.getByText("Plain words"),
        page.getByRole("img", { name: "A positioned picture" }),
        raised,
        page.getByText("Dimmed words"),
        page.getByText("Raised words"),
      ]) {
        expect(await leadsTo(page, target), String(target)).toBe("#card");
      }
    });

    test("leaves each control inside its own press", async () => {
      expect(
        await leadsTo(page, page.getByRole("link", { name: "Its own button" }))
      ).toBe("#button");
      // An inner linked box, from words raised above its own link.
      expect(
        await leadsTo(
          page,
          page.getByText("Inner words", { exact: true }).last()
        )
      ).toBe("#inner");
      // An enlarging picture opens, and what it opens can be pressed too.
      const opened = page.locator("[data-nx-lightbox]:popover-open");
      expect(
        await leadsTo(
          page,
          page.getByRole("button", { name: "Enlarge: Plan chart" })
        )
      ).toBe("");
      await expect(opened).toHaveCount(1);
      await press(page, opened.getByRole("img", { name: "Plan chart" }));
      expect(await page.evaluate(() => window.location.hash)).toBe("");
      await press(page, opened.getByRole("button", { name: "Close" }));
      await expect(opened).toHaveCount(0);
    });

    test("never reaches over what the page lays on top of it", async () => {
      expect(
        await leadsTo(page, page.getByRole("link", { name: "Menu" }))
      ).toBe("#menu");
    });

    test("keeps one Tab stop for the box's link, then one for each control", async () => {
      const stops = await page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "[data-nx-linked] :is(a[href], button)"
          ),
        ]
          .filter(element => {
            element.focus();
            return document.activeElement === element;
          })
          .map(
            element => element.getAttribute("href") ?? element.ariaLabel ?? ""
          )
      );
      expect(stops).toEqual([
        "#card",
        "#button",
        "Enlarge: Plan chart",
        "#inner",
      ]);
    });
  });
}
