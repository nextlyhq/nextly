/**
 * A text style made from a block, and the two links between them, in the
 * browser:
 *
 * - A styled Heading's Text group shows Letter case and Letter spacing up
 *   front.
 * - "Create text style from this block" makes a text style holding the
 *   Heading's font, size on Desktop and on Mobile, line height, weight,
 *   letter case and letter spacing; the Heading wears it in place of its
 *   own copies and looks the same; Design › Text opens on it.
 * - Edit beside the picker opens the text style the block wears, and the
 *   text style's "Show blocks that use it" lists the Heading and selects it.
 *
 * @module builder-text-style-from-block.spec
 */
import { expect, type Page } from "@playwright/test";

import {
  block,
  clickBlock,
  emptyHomepage,
  openEditorWith,
  pressSave,
} from "./canvas/editor-driver";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// The homepage Single is reseeded and edited here, and the site's classes
// are changed and restored.
test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const HOMEPAGE = "/admin/api/singles/homepage";
const H2 = "from-block-heading";

/** The Heading's own look, on Desktop and on Mobile. */
const DESKTOP = {
  fontFamily: "Georgia, serif",
  fontSize: "40px",
  lineHeight: 1.2,
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: "0.1em",
};
const MOBILE = { fontSize: "28px" };

const NODES = [
  {
    id: H2,
    type: "core/heading",
    version: 1,
    name: "Hero title",
    props: { text: "A heading made into a text style", level: "h2" },
    styles: {
      base: {
        base: { ...DESKTOP, color: "rgb(200, 0, 0)" },
        mobile: MOBILE,
      },
    },
  },
];

/** The stored `classes` section, as the site style holds it. */
async function storedClasses(page: Page): Promise<unknown[] | null> {
  const response = await page.request.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as Record<string, unknown>;
  return (item.classes as unknown[] | undefined) ?? null;
}

/** Store the site's classes, as a test's starting point or its cleanup. */
async function storeClasses(page: Page, classes: unknown): Promise<void> {
  const stored = await page.request.patch(SITE_STYLE, {
    data: { classes, _overwrite: true },
  });
  expect(
    stored.ok(),
    `storing the classes: ${stored.status()} ${await stored.text()}`
  ).toBe(true);
}

/** The homepage's stored nodes, draft included. */
async function storedNodes(page: Page): Promise<Record<string, unknown>[]> {
  const response = await page.request.get(`${HOMEPAGE}?draft=true`);
  const body = (await response.json()) as Record<string, unknown>;
  const item = (body.item ?? body) as {
    layout?: { nodes?: Record<string, unknown>[] };
  };
  return item.layout?.nodes ?? [];
}

/** Select a block and open the Style tab with its Text section open. */
async function textSectionOf(page: Page, id: string): Promise<void> {
  await clickBlock(page, id);
  // The inspector's own tab: Design, once open, has a "Styles" tab too.
  await page
    .getByTestId("inspector")
    .getByRole("tab", { name: "Style", exact: true })
    .click();
  const section = page
    .getByTestId("inspector")
    .getByRole("button", { name: /^Text(\s?has changes)?$/ });
  if ((await section.getAttribute("aria-expanded")) !== "true") {
    await section.click();
  }
}

/** The picker's button, named with what the block wears. */
const picker = (page: Page) =>
  page.getByRole("button", { name: /^Text style, / });

test.describe("a text style made from a block", () => {
  test.describe.configure({ timeout: 180_000 });

  let before: unknown[] | null = null;
  test.beforeEach(async ({ page }) => {
    before = await storedClasses(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await storeClasses(page, []);
  });
  test.afterEach(async ({ page }) => {
    // Off the homepage first: a text style in use cannot be removed.
    await emptyHomepage(page);
    await storeClasses(page, before ?? []);
  });

  test("holds the Heading's look, is worn by it, and the two open each other", async ({
    page,
  }) => {
    await openEditorWith(page, NODES, H2);
    await textSectionOf(page, H2);

    // Letter case and Letter spacing are up front in Text.
    const inspector = page.getByTestId("inspector");
    await expect(
      inspector.getByRole("radiogroup", { name: /^Letter case/ })
    ).toBeVisible();
    await expect(
      inspector.getByRole("radio", { name: "Uppercase" })
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      inspector.locator('[data-property="letterSpacing"]')
    ).toBeVisible();

    const heading = await block(page, H2);
    await expect(heading).toHaveCSS("font-size", "40px");

    // Made from the block, from the picker's menu.
    await picker(page).click();
    await page
      .getByRole("menuitem", { name: "Create text style from this block" })
      .click();

    // Design › Text opens on it.
    const popup = page.getByRole("dialog", { name: "Edit Heading text" });
    await expect(popup).toBeVisible();
    await expect(
      popup.getByRole("radio", { name: "Uppercase" })
    ).toHaveAttribute("aria-checked", "true");

    // Closed, so the panel behind it is read as an author sees it.
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);

    // The block wears it and looks the same.
    await expect(picker(page)).toHaveAccessibleName("Text style, Heading text");
    await expect(heading).toHaveCSS("font-size", "40px");
    await expect(heading).toHaveCSS("font-weight", "700");
    await expect(heading).toHaveCSS("text-transform", "uppercase");
    // 0.1em of 40px.
    await expect(heading).toHaveCSS("letter-spacing", "4px");
    await expect(heading).toHaveCSS("color", "rgb(200, 0, 0)");

    // The site stores the text style with the Heading's look.
    await expect
      .poll(async () => {
        const classes = ((await storedClasses(page)) ?? []) as {
          id: string;
          label?: string;
          role?: string;
          styles?: unknown;
        }[];
        return classes.find(entry => entry.label === "Heading text");
      })
      .toMatchObject({
        role: "text",
        styles: { base: { base: DESKTOP, mobile: MOBILE } },
      });

    // The block keeps only what isn't its text look.
    await pressSave(page);
    await expect
      .poll(async () => {
        const node = (await storedNodes(page)).find(each => each.id === H2);
        return node?.styles;
      })
      .toEqual({ base: { base: { color: "rgb(200, 0, 0)" } } });

    // Mobile follows the text style's own Mobile size.
    await page
      .getByRole("radiogroup", { name: "Device" })
      .getByRole("radio", { name: /^Mobile/ })
      .click();
    await expect(await block(page, H2)).toHaveCSS("font-size", "28px");
    await page
      .getByRole("radiogroup", { name: "Device" })
      .getByRole("radio", { name: /^Desktop/ })
      .click();

    // Edit beside the picker opens it again, and it lists the Heading.
    await textSectionOf(page, H2);
    await page
      .getByRole("button", { name: "Edit Heading text in Design › Text" })
      .click();
    const again = page.getByRole("dialog", { name: "Edit Heading text" });
    await expect(again).toBeVisible();
    await again
      .getByRole("button", { name: "Show blocks that use it" })
      .click();
    const wearers = again.getByRole("list", {
      name: "Blocks that use Heading text",
    });
    await expect(wearers.getByRole("button")).toHaveText(["Hero title"]);
  });
});
