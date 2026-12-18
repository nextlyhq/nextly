/**
 * A linked Box, Card or Column on a published page, as a visitor meets it:
 * the container keeps its own tag and holds one link stretched over it.
 *
 * - The pricing card opens /pricing from anywhere on it, and its "Start free
 *   trial" button opens /signup; at a phone's width too, and with scripts off.
 * - A picture set to enlarge inside it enlarges, and the card's text still
 *   opens the card's link.
 * - A linked Box inside a linked Card opens its own link, and the card's text
 *   outside it opens the card's.
 * - The keyboard meets one stop for the card's link, with a focus ring round
 *   the whole card, then one for each control inside it.
 * - A screen reader names the card's link by its heading, and axe finds
 *   nothing on the card.
 *
 * In the builder, a linked box no label or heading names says to add link
 * text, and Page checks list it; a link set on a heading inside a linked card
 * is refused with a button that uses the heading's link for the card, which
 * one Undo reverses.
 *
 * Written to run on the production server (`E2E_SERVER=production`) as well
 * as on dev. Captures of the card and the panel go to the test's output.
 *
 * @module tests/stretched-links.spec
 */
import { deflateSync } from "node:zlib";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

import {
  clickBlock,
  layerRow,
  openLayers,
  pressSave,
  selection,
} from "./canvas/editor-driver";
import { ADMIN } from "./support/admin";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

const API = "/admin/api";
const PAGES = `${API}/collections/pages/entries`;
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** CRC-32 of a PNG chunk's type and data. */
function crc32(bytes: Buffer): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A small gradient PNG, for the Image block to draw. */
function png(width = 240, height = 120): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      row[1 + x * 3] = (x * 255) / width;
      row[2 + x * 3] = (y * 255) / height;
      row[3 + x * 3] = 160;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const node = (
  id: string,
  type: string,
  props: Record<string, unknown>,
  children: unknown[] = []
) => ({
  id,
  type,
  version: 1,
  props,
  ...(children.length === 0 ? {} : { slots: { children } }),
});

/**
 * Open an admin page with no theme stored, so the admin follows the user's
 * theme, System, and with it the color scheme the browser context is in.
 */
async function openAdmin(page: Page, path: string): Promise<void> {
  await page.goto(`${ADMIN}${path}`);
  await expect(page.locator("main")).toBeVisible({ timeout: 30_000 });
}

/** Store a page through the API; its id and address. */
async function seedPage(
  page: Page,
  name: string,
  nodes: unknown[],
  status: "draft" | "published" = "published"
): Promise<{ id: string; slug: string }> {
  await openAdmin(page, "/");
  const slug = `${name}-${STAMP}`;
  const created = await page.request.post(PAGES, {
    data: {
      title: `${name} ${STAMP}`,
      slug,
      status,
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(
    created.ok(),
    `seeding ${name}: ${created.status()} ${await created.text()}`
  ).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

/** Upload a picture; its media id. */
async function uploadPicture(page: Page): Promise<string> {
  const uploaded = await page.request.post(`${API}/media`, {
    multipart: {
      file: { name: `card-${STAMP}.png`, mimeType: "image/png", buffer: png() },
    },
  });
  expect(uploaded.ok(), `uploading: ${uploaded.status()}`).toBe(true);
  return String(
    ((await uploaded.json()) as { item?: { id?: unknown } }).item?.id
  );
}

/** The published pricing card: the linked container its heading is in. */
function pricingCardOn(page: Page): Locator {
  return page
    .locator("[data-nx-linked]")
    .filter({ has: page.getByRole("heading", { name: "Pricing plans" }) });
}

/** Press the middle of an element with the mouse, as a visitor does. */
async function pressOn(page: Page, target: Locator): Promise<void> {
  // On screen first: a press is at a point in the window.
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) throw new Error("[e2e] nothing to press on");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Where a press lands: the path the page goes to. */
async function pressLeadsTo(
  page: Page,
  target: Locator,
  path: string
): Promise<void> {
  await Promise.all([
    page.waitForURL(url => url.pathname === path),
    pressOn(page, target),
  ]);
}

/** The pricing card of Q20's second example, with a picture that enlarges. */
function pricingCard(mediaId: string) {
  return node("pricing", "core/card", { as: "article", link: "/pricing" }, [
    node("title", "core/heading", { text: "Pricing plans", level: "h2" }),
    node("words", "core/text", { text: "Simple monthly plans." }),
    node("picture", "core/image", {
      mediaId,
      alt: "Plan chart",
      whenClicked: "enlarge",
    }),
    node("trial", "core/button", {
      label: "Start free trial",
      href: "/signup",
    }),
  ]);
}

/**
 * The pricing card's twin with no link, laid out beside it: a link laid over
 * a card must not move what the card holds.
 */
const UNLINKED_TWIN = node("twin", "core/card", { as: "article" }, [
  node("twin-title", "core/heading", { text: "Twin plans", level: "h2" }),
  node("twin-words", "core/text", { text: "Simple monthly plans." }),
]);

/**
 * A linked card whose blocks are drawn over its link: a heading raised by its
 * Position and overlap order, and a Box with an effect (an opacity), which
 * makes a stacking context of its own, with words and a Button inside it.
 */
const EFFECT = node("effect", "core/card", { link: "/effect-card" }, [
  {
    ...node("effect-title", "core/heading", {
      text: "With an effect",
      level: "h2",
    }),
    styles: {
      base: { base: { position: { type: "relative", zIndex: 5 } } },
    },
  },
  {
    ...node("dimmed", "core/box", {}, [
      node("effect-words", "core/text", { text: "Words in the effect." }),
      node("effect-button", "core/button", {
        label: "Inside an effect",
        href: "/effect-button",
      }),
    ]),
    styles: { base: { base: { opacity: 0.9 } } },
  },
]);

/** A linked Card holding a linked Box, each with words of its own. */
const NESTED = node("outer", "core/card", { link: "/outer" }, [
  node("outer-title", "core/heading", { text: "Outer card", level: "h2" }),
  node("outer-words", "core/text", { text: "The card's own words." }),
  node("inner", "core/box", { link: "/inner" }, [
    node("inner-title", "core/heading", { text: "Inner box", level: "h3" }),
    node("inner-words", "core/text", { text: "The box's own words." }),
  ]),
]);

test.describe("a linked card on a published page", () => {
  test.describe.configure({ timeout: 180_000 });

  let slug = "";
  test.beforeEach(async ({ page }) => {
    if (slug !== "") return;
    const mediaId = await uploadPicture(page);
    ({ slug } = await seedPage(page, "stretched", [
      pricingCard(mediaId),
      UNLINKED_TWIN,
      NESTED,
      EFFECT,
    ]));
  });

  for (const width of [1440, 320]) {
    test(`opens the card's link from its words, and the button's own, at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/${slug}`);
      const card = pricingCardOn(page);
      // The card keeps its own tag, with one link of its own first inside.
      expect(await card.evaluate(element => element.tagName)).toBe("ARTICLE");
      await pressLeadsTo(
        page,
        card.getByText("Simple monthly plans."),
        "/pricing"
      );
      await page.goBack();
      await Promise.all([
        page.waitForURL(url => url.pathname === "/signup"),
        page.getByRole("link", { name: "Start free trial" }).click(),
      ]);
    });
  }

  test("lays its blocks out as the same card with no link does", async ({
    page,
  }) => {
    await page.goto(`/${slug}`);
    const offset = (title: string) =>
      page.getByRole("heading", { name: title }).evaluate(heading => {
        const card = heading.parentElement as HTMLElement;
        const words = heading.nextElementSibling as HTMLElement;
        return {
          heading:
            heading.getBoundingClientRect().top -
            card.getBoundingClientRect().top,
          words:
            words.getBoundingClientRect().top -
            card.getBoundingClientRect().top,
        };
      });
    expect(await offset("Pricing plans")).toEqual(await offset("Twin plans"));
  });

  test("opens the card's link from blocks drawn over it, and keeps a Button inside one pressable", async ({
    page,
  }) => {
    await page.goto(`/${slug}`);
    await pressLeadsTo(
      page,
      page.getByText("Words in the effect."),
      "/effect-card"
    );
    await page.goBack();
    await Promise.all([
      page.waitForURL(url => url.pathname === "/effect-button"),
      page.getByRole("link", { name: "Inside an effect" }).click(),
    ]);
    await page.goBack();
    await pressLeadsTo(
      page,
      page.getByRole("heading", { name: "With an effect" }),
      "/effect-card"
    );
  });

  test("enlarges its picture, while the card's words still open its link", async ({
    page,
  }) => {
    await page.goto(`/${slug}`);
    await page.getByRole("button", { name: "Enlarge: Plan chart" }).click();
    await expect(page.locator("[data-nx-lightbox]:popover-open")).toHaveCount(
      1
    );
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-nx-lightbox]:popover-open")).toHaveCount(
      0
    );
    await pressLeadsTo(
      page,
      pricingCardOn(page).getByText("Simple monthly plans."),
      "/pricing"
    );
  });

  test("opens an inner linked box's link, and the outer card's outside it", async ({
    page,
  }) => {
    await page.goto(`/${slug}`);
    await pressLeadsTo(page, page.getByText("The box's own words."), "/inner");
    await page.goBack();
    await pressLeadsTo(page, page.getByText("The card's own words."), "/outer");
  });

  test("is one Tab stop for its link, with a ring round the whole card, then one per control", async ({
    page,
  }) => {
    await page.goto(`/${slug}`);
    const card = pricingCardOn(page);
    await card.evaluate(element => {
      // Start just before the card, so the next Tab is its first stop.
      const before = document.createElement("button");
      before.textContent = "before";
      element.before(before);
      before.focus();
    });
    const stops: string[] = [];
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press("Tab");
      stops.push(
        await page.evaluate(() => {
          const active = document.activeElement;
          return `${active?.tagName}:${active?.getAttribute("href") ?? active?.getAttribute("aria-label") ?? ""}`;
        })
      );
      if (step === 0) {
        // The ring is drawn on the link's area, which fills the card.
        // The ring is the link's own outline, and the link fills the card:
        // its box is the card's, within the card's 1px border.
        const ring = await page.evaluate(() => {
          const link = document.activeElement as HTMLElement;
          const style = getComputedStyle(link);
          const box = link.getBoundingClientRect();
          const holder = (
            link.parentElement as HTMLElement
          ).getBoundingClientRect();
          const near = (a: number, b: number) => Math.abs(a - b) <= 1.5;
          return {
            outline: style.outlineStyle,
            width: style.outlineWidth,
            fills:
              near(box.left, holder.left) &&
              near(box.top, holder.top) &&
              near(box.right, holder.right) &&
              near(box.bottom, holder.bottom),
          };
        });
        expect(ring).toEqual({ outline: "solid", width: "2px", fills: true });
        await card.screenshot({
          path: test.info().outputPath(`card-focused-${STAMP}.png`),
        });
      }
    }
    expect(stops).toEqual([
      "A:/pricing",
      "BUTTON:Enlarge: Plan chart",
      "A:/signup",
    ]);
  });

  test("names its link by its heading for a screen reader, and passes axe", async ({
    page,
  }) => {
    await page.goto(`/${slug}`);
    const link = page.getByRole("link", { name: "Pricing plans", exact: true });
    await expect(link).toHaveAttribute("href", "/pricing");
    // The name is short: the heading's words, not every word on the card.
    await expect(
      page.getByRole("link", { name: /Simple monthly plans/ })
    ).toHaveCount(0);
    const axe = await new AxeBuilder({ page })
      // The pricing card and the nested cards. The card whose Button sits in
      // a box at 90% opacity is left out: the opacity is the fixture's own,
      // there to test what an effect does to clicks.
      .include("article[data-nx-linked]")
      .include('[data-nx-linked]:has(> a[href="/outer"])')
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axe.violations).toEqual([]);
  });

  test("opens the card's link with scripts off", async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      javaScriptEnabled: false,
      storageState: { cookies: [], origins: [] },
    });
    try {
      const visitor = await context.newPage();
      await visitor.goto(`/${slug}`);
      await pressLeadsTo(
        visitor,
        pricingCardOn(visitor).getByText("Simple monthly plans."),
        "/pricing"
      );
    } finally {
      await context.close();
    }
  });
});

/**
 * A linked card for each Position, its words saying which: Absolute and Fixed
 * pinned to a corner of their frame, Absolute inside a Relative Box so its
 * frame is that Box.
 */
const POSITIONS = ["static", "relative", "absolute", "fixed", "sticky"];
function positionedCard(type: string) {
  const pinned = type === "absolute" || type === "fixed";
  return {
    ...node(`pos-${type}`, "core/card", { link: `/pos-${type}` }, [
      node(`pos-${type}-words`, "core/text", { text: `A ${type} card` }),
    ]),
    styles: {
      base: {
        base: {
          position: {
            type,
            ...(pinned ? { inset: { blockEnd: "0", inlineEnd: "0" } } : {}),
          },
        },
      },
    },
  };
}
const POSITIONED_PAGE = POSITIONS.map(type =>
  type === "absolute"
    ? {
        ...node("pos-frame", "core/box", {}, [
          node("pos-frame-words", "core/text", { text: "The frame's words" }),
          positionedCard(type),
        ]),
        styles: { base: { base: { position: { type: "relative" } } } },
      }
    : positionedCard(type)
);

test.describe("a linked card's Position on a published page", () => {
  test.describe.configure({ timeout: 180_000 });

  test("keeps its link filling the card whichever Position is set, Default among them", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { slug } = await seedPage(page, "positions", POSITIONED_PAGE);
    await page.goto(`/${slug}`);
    for (const type of POSITIONS) {
      const card = page
        .locator("[data-nx-linked]")
        .filter({ hasText: `A ${type} card` });
      // The link is laid over the box the card positions, its padding box:
      // inside its border, which the link does not cover.
      const boxes = await card.evaluate(element => {
        const link = element.querySelector("[data-nx-stretched-link]");
        if (link === null) return null;
        const outer = element.getBoundingClientRect();
        const inner = link.getBoundingClientRect();
        return {
          card: {
            x: outer.x + element.clientLeft,
            y: outer.y + element.clientTop,
            width: element.clientWidth,
            height: element.clientHeight,
          },
          link: {
            x: inner.x,
            y: inner.y,
            width: inner.width,
            height: inner.height,
          },
        };
      });
      if (boxes === null)
        throw new Error(`[e2e] the ${type} card drew no link`);
      // The link's box is the card's: a Default card is drawn as Relative,
      // so its link does not reach out to the page around it.
      for (const side of ["x", "y", "width", "height"] as const) {
        expect(
          Math.abs(boxes.link[side] - boxes.card[side]),
          `${type}: link ${side}`
        ).toBeLessThanOrEqual(1);
      }
    }
    await pressLeadsTo(
      page,
      page.getByText("A static card", { exact: true }),
      "/pos-static"
    );
  });
});

/**
 * The published card captured in a fresh context per color scheme, as a
 * visitor's browser set to that scheme first opens it.
 */
for (const scheme of ["light", "dark"] as const) {
  test.describe(`the published linked cards, ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    test.describe.configure({ timeout: 180_000 });

    test(`are captured at 320 and 1440 (${scheme})`, async ({ page }) => {
      const mediaId = await uploadPicture(page);
      const { slug } = await seedPage(page, `captured-${scheme}`, [
        pricingCard(mediaId),
        NESTED,
      ]);
      for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/${slug}`);
        await page.screenshot({
          path: test.info().outputPath(`published-${scheme}-${width}.png`),
          fullPage: true,
        });
      }
    });
  });
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`a linked container in the builder, ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    test.describe.configure({ timeout: 180_000 });

    /** The builder open on a page, its canvas drawn. */
    async function openBuilder(page: Page, id: string): Promise<void> {
      await openAdmin(page, `/collections/pages/${id}/builder?field=content`);
      await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
        timeout: 30_000,
      });
    }

    test("asks for link text where nothing names the link, and Page checks list it", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const { id } = await seedPage(
        page,
        `unnamed-${scheme}`,
        [
          node("plain", "core/box", { link: "/pricing" }, [
            node("plain-words", "core/text", { text: "Words, no heading" }),
          ]),
        ],
        "draft"
      );
      await openBuilder(page, id);
      await page
        .locator('[data-topbar="end"]')
        .getByRole("button", { name: /^(\d+ checks?|Checks)\b/ })
        .click();
      const checks = page.getByRole("dialog", { name: "Page checks" });
      await expect(
        checks.getByText("Linked box has no link text")
      ).toBeVisible();
      await checks.getByText("Linked box has no link text").click();
      await expect(
        page.getByText("Add link text so screen readers can name this link.")
      ).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`builder-link-text-${scheme}-1440.png`),
      });
    });

    test("refuses a link on a heading inside a linked card, and offers the card the heading's link", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const { id } = await seedPage(
        page,
        `refused-${scheme}`,
        [
          node("card", "core/card", { as: "article", link: "/pricing" }, [
            node("heading", "core/heading", { text: "Our plans", level: "h2" }),
          ]),
        ],
        "draft"
      );
      await openBuilder(page, id);
      // The heading's own Link, given an address, as an author types one.
      await clickBlock(page, "heading");
      const content = page.getByRole("tabpanel", { name: "Content" });
      const trigger = content.getByRole("button", { name: /^Link:/ });
      if (!(await trigger.isVisible())) {
        await content
          .getByRole("button", { name: /^Link\b/ })
          .first()
          .click();
      }
      await trigger.click();
      const search = page.getByRole("combobox", {
        name: "Search pages or paste a link for link",
      });
      await search.fill("/plans");
      await search.press("Enter");

      const offer = page.getByRole("button", {
        name: "Use this heading's link for the card",
      });
      await expect(
        page.getByText("A linked heading can't sit in a linked card.")
      ).toBeVisible();
      await expect(offer).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`builder-refusal-${scheme}-1440.png`),
      });
      await offer.focus();
      await page.keyboard.press("Enter");

      // The card links where the heading would have; the heading has none.
      await pressSave(page);
      await expect
        .poll(() => storedLinks(page, id))
        .toEqual({ card: "/plans", heading: null });
      // One Undo puts both back.
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await pressSave(page);
      await expect
        .poll(() => storedLinks(page, id))
        .toEqual({ card: "/pricing", heading: null });
    });
    test("selects the block under the pointer inside a linked card, and stays in the builder", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const { id } = await seedPage(
        page,
        `select-${scheme}`,
        [
          node("sel-card", "core/card", { as: "article", link: "/pricing" }, [
            node("sel-title", "core/heading", {
              text: "Pricing plans",
              level: "h2",
            }),
            node("sel-words", "core/text", { text: "Simple monthly plans." }),
            node("sel-trial", "core/button", {
              label: "Start free trial",
              href: "/signup",
            }),
          ]),
        ],
        "draft"
      );
      await openBuilder(page, id);
      const builder = page.url();
      // The canvas draws no link over the card, so the press reaches the
      // block under the pointer, and the editor's link guard keeps any link
      // from leaving.
      await clickBlock(page, "sel-words");
      await expect.poll(() => selection(page)).toEqual(["sel-words"]);
      expect(page.url()).toBe(builder);
      await clickBlock(page, "sel-trial");
      await expect.poll(() => selection(page)).toEqual(["sel-trial"]);
      expect(page.url()).toBe(builder);
    });

    test("says an effect inside makes only part of the card clickable, and that its Default is drawn as Relative", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const { id } = await seedPage(
        page,
        `effect-${scheme}`,
        [
          {
            ...node(
              "fx-card",
              "core/card",
              { as: "article", link: "/pricing" },
              [
                node("fx-title", "core/heading", {
                  text: "Pricing plans",
                  level: "h2",
                }),
                {
                  ...node("fx-tilted", "core/box", {}, [
                    node("fx-words", "core/text", { text: "Tilted words." }),
                  ]),
                  styles: { base: { base: { transform: "rotate(2deg)" } } },
                },
              ]
            ),
            styles: { base: { base: { position: { type: "static" } } } },
          },
        ],
        "draft"
      );
      await openBuilder(page, id);
      await openLayers(page);
      await layerRow(page, "fx-card").click();
      await expect.poll(() => selection(page)).toEqual(["fx-card"]);

      const content = page.getByRole("tabpanel", { name: "Content" });
      const effect = content.getByText(
        "An effect on Box makes only part of this card clickable."
      );
      if (!(await effect.isVisible())) {
        await content
          .getByRole("button", { name: /^Link\b/ })
          .first()
          .click();
      }
      await expect(effect).toBeVisible();
      await effect.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`builder-effect-${scheme}-1440.png`),
      });
      await content.getByRole("button", { name: "Show me" }).click();
      await expect.poll(() => selection(page)).toEqual(["fx-tilted"]);

      await layerRow(page, "fx-card").click();
      await expect.poll(() => selection(page)).toEqual(["fx-card"]);
      await page.getByRole("tab", { name: "Style" }).click();
      const position = page.locator(
        '.nx-style-inspector [data-section="position"]'
      );
      if ((await position.getAttribute("data-state")) !== "open") {
        await position.locator("button").first().click();
      }
      const note = position.getByText(
        "Drawn as Relative, because this card is a link."
      );
      await expect(note).toBeVisible();
      await note.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`builder-position-${scheme}-1440.png`),
      });
    });
  });
}

/** The card's and the heading's addresses as the page stores them. */
async function storedLinks(
  page: Page,
  id: string
): Promise<{ card: unknown; heading: unknown }> {
  const [card] = await storedPageNodes(page.request, PAGES, id);
  const props = card?.props as Record<string, unknown> | undefined;
  const slots = card?.slots as
    | { children?: { props?: Record<string, unknown> }[] }
    | undefined;
  return {
    card: props?.link ?? null,
    heading: slots?.children?.[0]?.props?.href ?? null,
  };
}
