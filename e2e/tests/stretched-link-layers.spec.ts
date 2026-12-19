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

/**
 * Every style that draws a block on a layer of its own, over the link of the
 * card around it: the effects, and a Position with an overlap order either
 * way.
 */
const LAYERS: Readonly<Record<string, Styles>> = {
  faded: { opacity: 0.6 },
  tilted: { transform: "rotate(3deg)" },
  "in perspective": { transform: "perspective(4000px) rotateY(20deg)" },
  blurred: { filter: "blur(1px)" },
  blended: { mixBlendMode: "multiply" },
  sticky: at("sticky", 2),
  absolute: {
    position: {
      type: "absolute",
      zIndex: 99,
      inset: { blockStart: "8px", inlineStart: "8px" },
    },
  },
  raised: at("relative", 99),
  lowered: at("relative", -1),
};

/** A linked card of each layer's own: words and a button in a block on it. */
const LAYER_CARDS = Object.entries(LAYERS).map(([name, styles], index) =>
  node(
    `layer-${index}`,
    "box",
    { link: `#card-${index}` },
    { minHeight: "120px" },
    [
      node(`layer-in-${index}`, "box", {}, styles, [
        node(`layer-words-${index}`, "text", { text: `Words ${name}` }),
        node(`layer-button-${index}`, "button", {
          label: `Button ${name}`,
          href: `#button-${index}`,
        }),
      ]),
    ]
  )
);

/** A box that scrolls, as its card lays it out, and drawn on a layer of its own. */
const SCROLLERS: Readonly<Record<string, Styles>> = {
  "in place": {},
  positioned: at("relative"),
};

/**
 * A linked card for each: a title, then the box that scrolls, holding a
 * button, words too long for it, and a linked box of its own.
 */
const SCROLL_CARDS = Object.entries(SCROLLERS).map(([name, styles], index) =>
  node(`scroll-card-${index}`, "box", { link: `#scroll-card-${index}` }, {}, [
    node(`scroll-title-${index}`, "heading", {
      text: `Above, ${name}`,
      level: "h2",
    }),
    node(
      `scroller-${index}`,
      "box",
      {},
      { ...styles, overflow: "auto", height: "120px" },
      [
        node(`scroll-button-${index}`, "button", {
          label: `Scrolls, ${name}`,
          href: `#scroll-button-${index}`,
        }),
        node(`scroll-words-${index}`, "text", {
          text: `Words ${name} that scroll. `.repeat(60),
        }),
        node(
          `scroll-inner-${index}`,
          "box",
          { link: `#scroll-inner-${index}` },
          undefined,
          [
            node(
              `scroll-inner-words-${index}`,
              "text",
              { text: `Linked, ${name}` },
              at("relative", 4)
            ),
          ]
        ),
      ]
    ),
  ])
);

const DOCUMENT = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    // Above the card, so its open dropdown lies over the card.
    node("menu", "menu", {
      label: "Site",
      phoneMenuOn: "never",
      links: [
        {
          id: "services",
          label: "Services",
          href: "#services",
          children: [{ id: "repairs", label: "Repairs", href: "#repairs" }],
        },
      ],
    }),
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
      node("under", "text", { text: "Lowered words" }, at("relative", -1)),
      node("raised", "box", {}, at("relative", 3), [
        node("raised-words", "text", { text: "Raised words" }),
        node("go", "button", { label: "Its own button", href: "#button" }),
        picture("zoom", "Plan chart", undefined, { whenClicked: "enlarge" }),
        node("clip", "embed", {
          src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          title: "The tour",
          load: "click",
        }),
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
    ...LAYER_CARDS,
    ...SCROLL_CARDS,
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

/** Open the drawn page, at an address of its own so a `#` link stays on it. */
async function serve(page: Page): Promise<void> {
  // For its context, so a tab a link opens is answered too.
  const served = page.context();
  await served.route("http://page.test/", route =>
    route.fulfill({ contentType: "text/html", body: html })
  );
  await served.route("http://page.test/photo.svg", route =>
    route.fulfill({ contentType: "image/svg+xml", body: PICTURE })
  );
  await page.goto("http://page.test/");
}

/**
 * Hold a finger on the middle of an element until the browser opens its menu,
 * and read what the menu was opened on: a link's address, or `null`. Through
 * Chromium's own input, as no other engine lets a test hold a touch.
 */
async function heldOn(page: Page, target: Locator): Promise<string | null> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) throw new Error("[e2e] nothing to hold");
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const menu = page.evaluate(
    () =>
      new Promise<string | null>(resolve => {
        document.addEventListener(
          "contextmenu",
          event => {
            const on = event.target as Element;
            resolve(on.closest("a")?.getAttribute("href") ?? null);
          },
          { once: true }
        );
      })
  );
  const input = await page.context().newCDPSession(page);
  await input.send("Input.synthesizeTapGesture", {
    ...point,
    duration: 1_000,
    gestureSourceType: "touch",
  });
  return menu;
}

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

/**
 * The engines, and how each tabs to a link: Firefox on macOS only with its
 * keyboard navigation pref on, and WebKit with Option-Tab, as Safari does.
 */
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
      browser = await engine.type.launch(engine.launch);
    });
    test.afterAll(async () => {
      await browser?.close();
    });
    test.beforeEach(async () => {
      if (browser === undefined)
        throw new Error(`${engine.name} never launched`);
      page = await browser.newPage({ viewport: { width: 800, height: 1200 } });
      await serve(page);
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
        page.getByText("Lowered words"),
        page.getByText("Raised words"),
      ]) {
        expect(await leadsTo(page, target), String(target)).toBe("#card");
      }
    });

    for (const [index, name] of Object.keys(LAYERS).entries()) {
      test(`opens from a ${name} block, and leaves the button in it its own press`, async () => {
        expect(await leadsTo(page, page.getByText(`Words ${name}`))).toBe(
          `#card-${index}`
        );
        expect(
          await leadsTo(
            page,
            page.getByRole("link", { name: `Button ${name}`, exact: true })
          )
        ).toBe(`#button-${index}`);
      });
    }

    for (const [index, name] of Object.keys(SCROLLERS).entries()) {
      test(`leaves a box that scrolls, ${name}, its wheel and what is in it`, async () => {
        const button = page.getByRole("link", { name: `Scrolls, ${name}` });
        expect(await leadsTo(page, button)).toBe(`#scroll-button-${index}`);
        const words = page.getByText(new RegExp(`^Words ${name} that`));
        const scrolled = () =>
          words.evaluate(element => element.parentElement?.scrollTop ?? -1);
        const box = await words.evaluate(element =>
          element.parentElement?.getBoundingClientRect().toJSON()
        );
        expect(await scrolled()).toBe(0);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
        await page.mouse.wheel(0, 60);
        await expect.poll(scrolled).toBeGreaterThan(0);
        // Scrolling is what a press in it is for: it opens nothing.
        expect(await leadsTo(page, words)).toBe("");
        // The rest of the card opens its link, and a linked box inside what
        // scrolls its own, from words raised over it.
        expect(
          await leadsTo(
            page,
            page.getByRole("heading", { name: `Above, ${name}` })
          )
        ).toBe(`#scroll-card-${index}`);
        expect(
          await leadsTo(page, page.getByText(`Linked, ${name}`).last())
        ).toBe(`#scroll-inner-${index}`);
      });
    }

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

    test("leaves a video's player its own press", async () => {
      // Answered here, so the test asks nothing of the provider.
      await page.route(/youtube/, route =>
        route.fulfill({ contentType: "text/html", body: "The player" })
      );
      const asked = page.waitForRequest(/youtube/);
      expect(await leadsTo(page, page.getByTitle("The tour"))).toBe("");
      // The press reached the poster's play link inside the frame.
      await asked;
    });

    test("keeps under a dropdown opened over it", async () => {
      await page.getByRole("button", { name: /Services/ }).click();
      const inDropdown = page.getByRole("link", { name: "Repairs" });
      // The premise: it is open over the card, not above it.
      const over = await inDropdown.evaluate(link => {
        const card = document.querySelector("[data-nx-linked]");
        if (card === null) return false;
        const middle = (({ top, height }) => top + height / 2)(
          link.getBoundingClientRect()
        );
        return middle > card.getBoundingClientRect().top;
      });
      expect(over).toBe(true);
      expect(await leadsTo(page, inDropdown)).toBe("#repairs");
    });

    test("answers a tap as it answers a click", async () => {
      const touch = await browser?.newContext({
        hasTouch: true,
        viewport: { width: 390, height: 900 },
      });
      if (touch === undefined) throw new Error(`${engine.name} never launched`);
      try {
        const phone = await touch.newPage();
        await serve(phone);
        const tap = async (target: Locator): Promise<string> => {
          await phone.evaluate(() => {
            window.location.hash = "";
          });
          await target.scrollIntoViewIfNeeded();
          const box = await target.boundingBox();
          if (box === null) throw new Error("[e2e] nothing to tap");
          await phone.touchscreen.tap(
            box.x + box.width / 2,
            box.y + box.height / 2
          );
          return phone.evaluate(() => window.location.hash);
        };
        expect(
          await tap(phone.getByRole("heading", { name: "A raised title" }))
        ).toBe("#card");
        expect(
          await tap(phone.getByRole("link", { name: "Its own button" }))
        ).toBe("#button");
        if (engine.name === "chromium") {
          expect(
            await heldOn(
              phone,
              phone.getByRole("heading", { name: "A raised title" })
            )
          ).toBe("#card");
        }
      } finally {
        await touch.close();
      }
    });

    test("is a link to everything a browser does with one, from words and a picture", async () => {
      const raised = page.getByRole("heading", { name: "A raised title" });
      const picture = page.getByRole("img", { name: "A positioned picture" });
      for (const target of [raised, picture]) {
        await target.scrollIntoViewIfNeeded();
        const at = await target.boundingBox();
        if (at === null) throw new Error("[e2e] nothing to press on");
        const [x, y] = [at.x + at.width / 2, at.y + at.height / 2] as const;
        // A middle-click, and a click with the key that opens a new tab. The
        // WebKit a test drives opens none for either, so there what is read
        // is the link the browser is handed the press on.
        for (const button of ["middle", "left"] as const) {
          const landed = page.evaluate(
            () =>
              new Promise<string | null>(resolve => {
                for (const kind of ["click", "auxclick"]) {
                  document.addEventListener(
                    kind,
                    event =>
                      resolve(
                        (event.target as Element)
                          .closest("a")
                          ?.getAttribute("href") ?? null
                      ),
                    { once: true }
                  );
                }
              })
          );
          const tab =
            engine.name === "webkit"
              ? undefined
              : page.context().waitForEvent("page");
          if (button === "left") await page.keyboard.down("ControlOrMeta");
          await page.mouse.click(x, y, { button });
          if (button === "left") await page.keyboard.up("ControlOrMeta");
          expect(await landed, button).toBe("#card");
          const opened = await tab;
          if (opened !== undefined) {
            await expect
              .poll(() => opened.url(), button)
              .toBe("http://page.test/#card");
            await opened.close();
            // The page itself stays where it is.
            expect(await page.evaluate(() => window.location.hash)).toBe("");
          }
        }
        // A browser's menu offers what it is opened on: the link.
        const offered = page.evaluate(
          () =>
            new Promise<string | null>(resolve => {
              document.addEventListener(
                "contextmenu",
                event => {
                  event.preventDefault();
                  const on = event.target as Element;
                  resolve(on.closest("a")?.getAttribute("href") ?? null);
                },
                { once: true }
              );
            })
        );
        await target.click({ button: "right", force: true });
        expect(await offered).toBe("#card");
      }
    });

    test("is one link to a screen reader, named by its heading", async () => {
      await expect(
        page.getByRole("link", { name: "A raised title", exact: true })
      ).toHaveCount(1);
      await expect(
        page.getByRole("link", { name: "A raised title", exact: true })
      ).toHaveAttribute("href", "#card");
      // The words and the picture are read as themselves, beside the link.
      await expect(
        page.getByRole("heading", { name: "A raised title" })
      ).toHaveCount(1);
      await expect(
        page.getByRole("link").filter({ hasText: "Plain words" })
      ).toHaveCount(0);
    });

    test("never reaches over what the page lays on top of it", async () => {
      expect(
        await leadsTo(page, page.getByRole("link", { name: "Menu" }))
      ).toBe("#menu");
    });

    test("is one Tab stop for the box's link, then one for each control", async () => {
      await page
        .locator("[data-nx-linked]")
        .first()
        .evaluate(card => {
          // Start just before the card, so the next Tab is its first stop.
          const before = document.createElement("button");
          before.textContent = "before";
          card.before(before);
          before.focus();
        });
      const stops: string[] = [];
      // A frame keeps the focus for each stop inside it, so a stop is written
      // down once; the walk ends at the card's last control, or gives up.
      for (let press = 0; press < 10 && stops.at(-1) !== "#inner"; press += 1) {
        await page.keyboard.press(engine.tab);
        const stop = await page.evaluate(() => {
          const active = document.activeElement;
          return (
            active?.getAttribute("href") ??
            active?.getAttribute("aria-label") ??
            active?.getAttribute("title") ??
            active?.tagName ??
            ""
          );
        });
        if (stop !== stops.at(-1)) stops.push(stop);
        if (stop === "#card") {
          // Its ring is drawn over the card's blocks, round all of it.
          const ring = await page.evaluate(() => {
            const card = document.querySelector("[data-nx-linked]");
            if (card === null) return null;
            const { outlineStyle, outlineWidth } = getComputedStyle(
              card,
              "::after"
            );
            return `${outlineStyle} ${outlineWidth}`;
          });
          expect(ring).toBe("solid 2px");
        }
      }
      expect(stops).toEqual([
        "#card",
        "#button",
        "Enlarge: Plan chart",
        "The tour",
        "#inner",
      ]);
    });
  });
}
