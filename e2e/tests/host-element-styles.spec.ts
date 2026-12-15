/**
 * The admin looks as it does on its own in a site whose stylesheet styles bare
 * elements.
 *
 * The admin mounts inside the site's document, so the site's global CSS is in
 * the cascade with it. A site's own rules are usually unlayered (`h2 { ... }`
 * in a `globals.css`), and an unlayered rule beats every layered one whatever
 * their specificity, so it beat the admin's Tailwind-built sheet, which is all
 * layered: a blog template's `h2 { font-size: clamp(...) }` drew every
 * dashboard card title at 36px on the card's fixed 20px line, clipped.
 *
 * The site's rules are added to the site page, then the admin is opened
 * through the site's own link, as a site linking to its admin does, so the
 * rules are in the document the admin renders into. The admin's elements are
 * compared on the computed properties such rules reach with a load of the
 * admin where no site rule exists.
 *
 * One part of the admin is meant to take the site's rules: the Page Builder's
 * canvas, which draws the site's own page in the admin's document and has to
 * look like the finished page. The second test holds both sides of that.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { resetToDefault } from "./support/dashboard-layout";
import { defaultSizeOf } from "./support/dashboard-sizes";
import { LOCK } from "./support/locks";
import { ok } from "./support/releases-api";
import { test } from "./support/test";
import { canvasFrame } from "./support/canvas-frame";

// The canvas test writes the homepage's layout, and the dashboard test places a
// card on the reader's dashboard, both shared with other specs; see
// support/locks.ts. A lock holds for the whole file.
test.describe.configure({ lock: [LOCK.homepage, LOCK.dashboard] });

/** The card whose header line the paragraph is read from. */
const SUBTITLED_CARD = "core/count";

/** The reader's layout as the layout read answers it, with what a write needs. */
interface LayoutRead {
  version: number;
  scope: string;
  placements: Array<{
    id: string;
    widgetId: string;
    w: number;
    h: number;
    removed?: boolean;
    config?: Record<string, unknown>;
  }>;
}

async function readLayout(page: Page): Promise<LayoutRead> {
  return ok<LayoutRead>(await page.request.get("/admin/api/dashboard/layout"));
}

/**
 * Put a Count card for posts on the reader's dashboard, replacing any other
 * Count card. A card set to a collection is titled by it, with its widget's name
 * on the line beneath, so its header draws that paragraph whatever its data
 * holds: on every dashboard, in both reads, the same element.
 *
 * Returns what puts the reader's dashboard back as it was, for the test to run
 * however it ends, so the dashboard specs after it read the layout they expect:
 * the default again for a reader who had none of their own, their own cards
 * otherwise.
 */
async function placeSubtitledCard(page: Page): Promise<() => Promise<void>> {
  const before = await readLayout(page);
  const others = before.placements.filter(
    placement => placement.widgetId !== SUBTITLED_CARD
  );
  await ok(
    await page.request.put("/admin/api/dashboard/layout", {
      data: {
        placements: [
          {
            id: "e2e-host-styles-count",
            widgetId: SUBTITLED_CARD,
            ...(await defaultSizeOf(page, SUBTITLED_CARD)),
            removed: false,
            config: { collection: "posts" },
          },
          ...others,
        ],
        version: before.version,
        scope: before.scope,
      },
    })
  );
  return async () => {
    // Version 0 is no saved layout: the reader followed the default.
    if (before.version === 0) {
      await resetToDefault(page);
      return;
    }
    const now = await readLayout(page);
    await ok(
      await page.request.put("/admin/api/dashboard/layout", {
        data: {
          placements: before.placements,
          version: now.version,
          scope: now.scope,
        },
      })
    );
  };
}

/**
 * Rules a site's own stylesheet commonly carries, written to differ from the
 * admin's look on every property compared below. Unlayered, as a site's
 * `globals.css` is. The heading rule is the blog template's, at its widest.
 */
const SITE_RULES = `
  /* e2e: a site's element rules */
  body { line-height: 2.5; }
  h1, h2, h3, h4, h5, h6 {
    font-size: clamp(1.5rem, 4vw, 2.25rem);
    line-height: 1.1;
    letter-spacing: -0.04em;
    text-transform: uppercase;
    margin: 0 0 1rem;
  }
  p { font-size: 1.25rem; line-height: 2; margin: 0 0 1.5rem; color: rgb(200, 0, 0); }
  a { color: rgb(0, 0, 238); text-decoration: underline; }
  button {
    padding: 1rem 2rem;
    border-radius: 9999px;
    background-color: rgb(0, 0, 0);
    color: rgb(255, 255, 255);
    font-size: 1.5rem;
    line-height: 2;
  }
`;

/** The computed properties compared: what the rules above set. */
const PROPERTIES = [
  "font-size",
  "line-height",
  "letter-spacing",
  "text-transform",
  "color",
  "background-color",
  "margin-top",
  "margin-bottom",
  "padding-top",
  "padding-left",
  "border-top-left-radius",
  "text-decoration-line",
] as const;

type Styles = Record<string, Record<string, string>>;

/** One element's computed properties. */
function stylesOf(element: Locator): Promise<Record<string, string>> {
  return element.evaluate(
    (node, properties) => {
      const computed = window.getComputedStyle(node);
      return Object.fromEntries(
        properties.map(property => [
          property,
          computed.getPropertyValue(property),
        ])
      );
    },
    [...PROPERTIES]
  );
}

/** Every dashboard card's title, the heading inside its header. */
function cardTitles(page: Page): Locator {
  return page.getByTestId("widget-card-header").locator("h2");
}

/**
 * The dashboard's elements of each kind a site rule names, read once the
 * cards have drawn, keyed by what they are so two reads compare by element.
 * The pointer is moved off the page first so no reading includes a hover.
 */
async function dashboardStyles(page: Page): Promise<Styles> {
  await page.mouse.move(0, 0);
  await expect(cardTitles(page).first()).toBeVisible({ timeout: 30_000 });
  // The admin's own main, by its id: a site page left mounted (hidden) beside
  // the admin has a `main` of its own, whose paragraph is the site's.
  const main = page.locator("#nextly-main-content:visible");
  const styles: Styles = {
    heading: await stylesOf(main.getByRole("heading", { level: 1 })),
    // The placed Count card's header line, the widget's name beneath the
    // collection it counts: the same element in both reads. The first
    // paragraph on the page is not: another spec finishing a setup step takes
    // the setup card's away. A missing line fails the read rather than leaving
    // the paragraph uncompared.
    paragraph: await stylesOf(
      main
        .getByTestId(`widget-cell-${SUBTITLED_CARD}`)
        .getByTestId("widget-card-subtitle")
    ),
    button: await stylesOf(
      page.getByRole("button", { name: "Customize dashboard" })
    ),
    link: await stylesOf(
      page.getByRole("navigation").getByRole("link", { name: "Dashboard" })
    ),
  };
  for (const title of await cardTitles(page).all()) {
    styles[`card title "${await title.getAttribute("title")}"`] =
      await stylesOf(title);
  }
  return styles;
}

test("the admin's dashboard looks the same in a site that styles bare elements", async ({
  page,
}) => {
  // The admin with no site rule in the document: what it should look like.
  await gotoAdmin(page, "");
  const restoreLayout = await placeSubtitledCard(page);
  try {
    await gotoAdmin(page, "");
    const alone = await dashboardStyles(page);

    // The site page, with the site's rules.
    await page.goto("/e2e-site");
    await expect(page.getByTestId("site-harness")).toBeVisible();
    await page.addStyleTag({ content: SITE_RULES });
    // The positive control: the rules are live in this document. The heading is
    // drawn at the rule's 36px, the paragraph in its red.
    const site = page.getByTestId("site-harness");
    await expect(site.getByRole("heading", { level: 1 })).toHaveCSS(
      "font-size",
      "36px"
    );
    await expect(site.locator("p")).toHaveCSS("color", "rgb(200, 0, 0)");

    // Into the admin through the site's link, without a document load, so the
    // site's rules stay in the document.
    await site.getByRole("link", { name: "Open the admin" }).click();
    await expect(
      page.getByRole("navigation").getByRole("link", { name: "Dashboard" })
    ).toBeVisible({ timeout: 30_000 });
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll("style")].some(style =>
          style.textContent?.includes("e2e: a site's element rules")
        )
      )
    ).toBe(true);

    // Each card title in the title style of the card type ramp, and wholly
    // inside its lines: the title's own span, cut to one line under a subtitle
    // and to two lines without one, shows the whole height of its text.
    // Read once the cards have drawn, which the dashboard does after its data.
    await expect(cardTitles(page).first()).toBeVisible({ timeout: 30_000 });
    const titles = await cardTitles(page).all();
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) {
      await expect(title).toHaveCSS("font-size", "14px");
      await expect(title).toHaveCSS("line-height", "20px");
      const fits = await title
        .locator(":scope > span")
        .first()
        .evaluate(span => span.scrollHeight <= span.clientHeight);
      expect(fits).toBe(true);
    }

    // And every element read looks as it does with no site rule at all. The
    // cards are compared where both reads drew them: another spec's content can
    // bring a card in or take one out between the reads, and what is compared
    // here is each element's look, not which cards the dashboard shows.
    const amid = await dashboardStyles(page);
    const shared = Object.keys(alone).filter(key => key in amid);
    // Never satisfied by an empty comparison: the page's own elements always,
    // and at least one card's title.
    expect(shared).toEqual(
      expect.arrayContaining(["heading", "paragraph", "button", "link"])
    );
    expect(shared.some(key => key.startsWith("card title"))).toBe(true);
    expect(Object.fromEntries(shared.map(key => [key, amid[key]]))).toEqual(
      Object.fromEntries(shared.map(key => [key, alone[key]]))
    );
  } finally {
    await restoreLayout();
  }
});

/** The homepage single's API, whose layout the Page Builder edits. */
const HOMEPAGE_API = "/admin/api/singles/homepage";

/** The homepage form's action that opens the Page Builder. */
const OPEN_BUILDER_ACTION = /^Open in builder$/;
/**
 * The Page Builder card on the form, whose way in is named as the document
 * bar's is, so a lookup by that name is scoped to the card.
 */
const PAGE_BUILDER_CARD = '[data-slot="page-builder-card"]';

/** An element rule in the admin's document, which no block style sets. */
const SITE_HEADING_RULE = "h2 { text-transform: uppercase; }";

test("the Page Builder's canvas is a document of its own, which the admin's element rules do not reach", async ({
  page,
}) => {
  /*
   * The page is drawn in the canvas's own frame, whose document holds the page
   * and the site's sheet alone: a rule in the admin's document styles the
   * admin and never the page, the isolation that keeps the admin's theme and
   * stylesheets off what the author edits. The rule is put in the admin's
   * document once it has loaded, the way a site's stylesheet loaded into the
   * admin would be.
   */
  const heading = "A heading the site styles";
  const stored = await page.request.patch(HOMEPAGE_API, {
    data: {
      layout: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "site-styled",
            type: "core/heading",
            version: 1,
            props: { text: heading, level: "h2" },
          },
        ],
      },
      _overwrite: true,
    },
  });
  expect(stored.ok(), `seeding the homepage layout: ${stored.status()}`).toBe(
    true
  );

  await gotoAdmin(page, "/singles/homepage");
  await page
    .locator(PAGE_BUILDER_CARD)
    .getByRole("link", { name: OPEN_BUILDER_ACTION })
    .click();
  const canvasHeading = canvasFrame(page)
    .locator(".nx-canvas h2")
    .filter({ hasText: heading })
    .first();
  await expect(canvasHeading).toBeVisible({ timeout: 30_000 });
  await page.evaluate(rule => {
    const style = document.createElement("style");
    style.dataset.e2eSiteRule = "";
    style.textContent = rule;
    document.head.append(style);
  }, SITE_HEADING_RULE);
  // The control: the rule is in the admin's document and applies there.
  await expect(page.locator("style[data-e2e-site-rule]")).toHaveCount(1);
  expect(
    await page.evaluate(() => {
      const probe = document.createElement("h2");
      document.body.append(probe);
      const transform = getComputedStyle(probe).textTransform;
      probe.remove();
      return transform;
    })
  ).toBe("uppercase");
  // The page in the canvas does not take it.
  await expect(canvasHeading).toHaveCSS("text-transform", "none");
});
