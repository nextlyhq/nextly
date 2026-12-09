/**
 * A block style's editor shows the block drawn with the style in each state,
 * under the bar, and the sample follows the edit before it is stored.
 *
 * - On a page with no button, Outline's hover background changes only the
 *   Hover tile, while the write is still on its way.
 * - A border width typed in the editor is the sample's computed border on
 *   every side before the write is stored, and the stored style holds the
 *   same width on its four sides.
 * - The sample is drawn as the canvas draws: a sample button's computed
 *   style equals an Outline button's on the canvas.
 * - The sample follows the page preview's mode and the device edited.
 * - "Back to block editing" is reached and pressed from the keyboard.
 * - The editor, sample shown, passes the accessibility check in both themes.
 * - A shared style opened from Design's Shared styles shows its sample on a
 *   Box holding a heading and text while nothing on the page wears it, and
 *   its ⋯ menu's Duplicate makes a copy one Undo takes away again.
 */
import {
  expect,
  type APIRequestContext,
  type FrameLocator,
  type Page,
} from "@playwright/test";

import {
  block,
  OPEN_BUILDER_ACTION,
  openEditorWith,
  PAGE_BUILDER_CARD,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { openDesignGroup } from "./support/design-groups";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const OUTLINE_ID = "look:core/button:outline";

type Stored = Record<string, unknown>;

/** The stored `classes` section: the site's own styles and its edits. */
async function storedClasses(api: APIRequestContext): Promise<Stored[]> {
  const response = await api.get(SITE_STYLE);
  expect(response.ok(), `reading the site style: ${response.status()}`).toBe(
    true
  );
  const body = (await response.json()) as Stored;
  const item = (body.item ?? body) as Stored;
  return (item.classes as Stored[] | undefined) ?? [];
}

async function storeClasses(
  api: APIRequestContext,
  classes: readonly unknown[]
): Promise<void> {
  const stored = await api.patch(SITE_STYLE, {
    data: { classes, _overwrite: true },
  });
  expect(stored.ok(), `storing the block styles: ${stored.status()}`).toBe(
    true
  );
}

/** A shared style the site made, worn by nothing on the page. */
const CARD_LOOK = {
  id: "e2e-card-look",
  slug: "card-look",
  label: "Card look",
  orderIndex: 200,
  styles: { base: { base: { opacity: 0.6 } } },
};

/** A shared style's row in Design's Styles tab. */
const sharedRow = (page: Page, name: string) =>
  page
    .getByRole("region", { name: "Design panel" })
    .getByRole("button", { name: new RegExp(`^${name},`) });

/** The next stored write of the site style. */
function styleWrite(page: Page) {
  return page.waitForResponse(
    response =>
      new URL(response.url()).pathname === SITE_STYLE &&
      ["PATCH", "PUT"].includes(response.request().method()) &&
      response.ok()
  );
}

/** A heading: the page under test has no button. */
const heading = {
  id: "ses-heading",
  type: "core/heading",
  version: 1,
  props: { text: "No buttons here", level: "h2" },
};

/** A button wearing Outline, for the canvas side of a comparison. */
const outlineButton = {
  id: "ses-button",
  type: "core/button",
  version: 1,
  props: { label: "Get started" },
  classes: [OUTLINE_ID],
};

/** Open Design on its Styles tab, Button's styles unfolded. */
async function openStyles(page: Page): Promise<void> {
  const panel = page.getByRole("region", { name: "Design panel" });
  await page.getByRole("navigation", { name: "Editor panels" }).waitFor();
  const restored = await panel
    .waitFor({ timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!restored) {
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Design", exact: true })
      .click();
  }
  const tab = panel.getByRole("tab", { name: /^Styles/ });
  await tab.click();
  const blockStyles = page.getByRole("region", { name: "Block styles" });
  await expect(blockStyles).toBeVisible();
  await openDesignGroup(blockStyles, "Button");
}

/** Open Outline in the style editor, from its row in Styles. */
async function editOutline(page: Page): Promise<void> {
  await openStyles(page);
  await page
    .getByRole("region", { name: "Block styles" })
    .getByRole("list", { name: "Button styles" })
    .getByRole("button", { name: /^Outline(,|$)/ })
    .click();
  await expect(
    page.getByRole("group", { name: "Editing Outline" })
  ).toBeVisible();
}

const sampleRegion = (page: Page) =>
  page.getByRole("region", { name: "Sample of Outline in each state" });

const sampleFrame = (page: Page): FrameLocator =>
  page.frameLocator('iframe[title="Sample of Outline in each state"]');

/** A computed property of the button in one state's tile. */
function tileStyle(
  page: Page,
  state: string,
  property: string
): Promise<string> {
  return sampleFrame(page)
    .locator(`[data-sample-state="${state}"] button`)
    .evaluate(
      (element, name) => getComputedStyle(element).getPropertyValue(name),
      property
    );
}

/** Each tile's button's background, by state. */
async function tileBackgrounds(page: Page): Promise<Record<string, string>> {
  const states = ["base", "hover", "focus", "active", "disabled"];
  const read = await Promise.all(
    states.map(state => tileStyle(page, state, "background-color"))
  );
  return Object.fromEntries(states.map((state, at) => [state, read[at]]));
}

/**
 * Hold every write of the site style until released, so what the sample
 * shows meanwhile is the edit on its way, never a stored read.
 */
async function holdStyleWrites(page: Page): Promise<() => void> {
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(`**${SITE_STYLE}*`, async route => {
    try {
      if (["PATCH", "PUT"].includes(route.request().method())) await held;
      await route.continue();
    } catch {
      // The page went away with the request held: nothing is left to answer.
    }
  });
  return release;
}

/** Choose a state from the bar's State switch. */
async function chooseState(page: Page, name: string): Promise<void> {
  const bar = page.getByRole("group", { name: "Editing Outline" });
  await bar.getByRole("button", { name: /^State: / }).click();
  await page
    .getByRole("menuitemradio", { name: new RegExp(`^${name}`) })
    .click();
  await expect(
    bar.getByRole("button", { name: new RegExp(`^State: ${name}`) })
  ).toBeVisible();
}

/** Open a section of the editor's controls unless it is open. */
async function openSection(page: Page, name: string): Promise<void> {
  const header = page
    .getByTestId("inspector")
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .first();
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
}

test.describe("a block style's sample", () => {
  let before: Stored[] = [];

  test.beforeEach(async ({ page }) => {
    before = await storedClasses(page.request);
  });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await storeClasses(page.request, before);
  });

  test("on a page with no button, a hover background changes only the Hover tile, before it is stored", async ({
    page,
  }) => {
    await openEditorWith(page, [heading], heading.id);
    await editOutline(page);
    await expect(sampleRegion(page)).toBeVisible();
    await expect(sampleRegion(page)).toContainText("Desktop · Light");
    const tiles = sampleFrame(page).locator("[data-sample-state]");
    await expect(tiles).toHaveCount(5);
    await expect(tiles.nth(0)).toHaveAttribute("aria-label", "Outline, Normal");
    await expect(tiles.nth(1)).toHaveAttribute("aria-label", "Outline, Hover");
    await expect(tiles.nth(2)).toHaveAttribute("aria-label", "Outline, Focus");
    await expect(tiles.nth(3)).toHaveAttribute(
      "aria-label",
      "Outline, Pressed"
    );
    // The Button's own defaults are drawn though no button is on the page:
    // the sample compiles them for its own block.
    expect(await tileStyle(page, "base", "padding-left")).not.toBe("0px");
    expect(await tileStyle(page, "base", "display")).not.toBe("inline");
    const was = await tileBackgrounds(page);

    await chooseState(page, "Hover");
    await expect(tiles.nth(1)).toHaveAttribute("aria-current", "true");
    const release = await holdStyleWrites(page);
    await openSection(page, "Background");
    // Background's own colour row is named "Color", the section saying what
    // it colours.
    const field = page
      .getByTestId("inspector")
      .getByRole("region", { name: /^Background(\s?has changes)?$/ })
      .getByRole("textbox", { name: /^Color(\s|$)/ });
    await field.fill("#ff0000");
    await field.press("Enter");

    await expect
      .poll(() => tileStyle(page, "hover", "background-color"))
      .toBe("rgb(255, 0, 0)");
    const now = await tileBackgrounds(page);
    expect(now.base).toBe(was.base);
    expect(now.focus).toBe(was.focus);
    expect(now.active).toBe(was.active);
    expect(now.disabled).toBe(was.disabled);
    // Let the held write land before the stored styles are put back.
    const stored = styleWrite(page);
    release();
    await stored;
  });

  test("a typed border width is the sample's border before it is stored, and is stored on all four sides", async ({
    page,
  }) => {
    await openEditorWith(page, [heading], heading.id);
    await editOutline(page);
    const release = await holdStyleWrites(page);
    await openSection(page, "Border");
    const border = page.locator('[data-property="border"]');
    await expect(
      border.getByRole("button", { name: "Same on all sides" })
    ).toHaveAttribute("aria-pressed", "true");
    const width = border.getByRole("textbox", { name: "Width" });
    await width.fill("2");
    await width.blur();

    for (const side of ["top", "right", "bottom", "left"]) {
      await expect
        .poll(() => tileStyle(page, "base", `border-${side}-width`))
        .toBe("2px");
    }

    const stored = page.waitForResponse(
      response =>
        new URL(response.url()).pathname === SITE_STYLE &&
        ["PATCH", "PUT"].includes(response.request().method()) &&
        response.ok()
    );
    release();
    await stored;
    const outline = (await storedClasses(page.request)).find(
      entry => entry.id === OUTLINE_ID
    ) as { styles?: { base?: { base?: { border?: { width?: unknown } } } } };
    expect(outline.styles?.base?.base?.border?.width).toEqual({
      blockStart: "2px",
      blockEnd: "2px",
      inlineStart: "2px",
      inlineEnd: "2px",
    });
  });

  test("is drawn as the canvas draws: a sample button's computed style is the canvas's Outline button's", async ({
    page,
  }) => {
    await openEditorWith(page, [outlineButton], outlineButton.id);
    await editOutline(page);
    await expect(
      sampleFrame(page).locator('[data-sample-state="base"] button')
    ).toBeVisible();
    const properties = [
      "background-color",
      "color",
      "border-top-width",
      "border-top-style",
      "border-top-color",
      "border-top-left-radius",
      "padding-top",
      "padding-left",
      "font-family",
      "font-size",
      "font-weight",
      "line-height",
    ];
    const read = (element: Element, names: string[]) =>
      names.map(name => getComputedStyle(element).getPropertyValue(name));
    const canvas = await (
      await block(page, outlineButton.id)
    ).evaluate(read, properties);
    const sample = await sampleFrame(page)
      .locator('[data-sample-state="base"] button')
      .evaluate(read, properties);
    expect(sample).toEqual(canvas);
  });

  test("follows the page preview into Dark, and the device edited", async ({
    page,
  }) => {
    await openEditorWith(page, [heading], heading.id);
    await editOutline(page);
    const light = await sampleFrame(page)
      .locator('[data-sample-state="base"]')
      .evaluate(element => getComputedStyle(element).backgroundColor);
    await page.getByRole("button", { name: "Preview in dark mode" }).click();
    await expect(sampleRegion(page)).toContainText("Desktop · Dark");
    await expect
      .poll(() =>
        sampleFrame(page)
          .locator('[data-sample-state="base"]')
          .evaluate(element => getComputedStyle(element).backgroundColor)
      )
      .not.toBe(light);

    await page
      .getByRole("radiogroup", { name: "Device" })
      .getByRole("radio", { name: /^Mobile/ })
      .click();
    await expect(sampleRegion(page)).toContainText("Mobile · Dark");
    // Laid out at the device's width, as the canvas is.
    const canvasWidth = await (
      await block(page, heading.id)
    ).evaluate(element => element.ownerDocument.defaultView?.innerWidth);
    await expect
      .poll(() =>
        sampleFrame(page)
          .locator("body")
          .evaluate(element => element.ownerDocument.defaultView?.innerWidth)
      )
      .toBe(canvasWidth);
  });

  test("reaches and presses Back to block editing from the keyboard", async ({
    page,
  }) => {
    await openEditorWith(page, [heading], heading.id);
    await editOutline(page);
    const bar = page.getByRole("group", { name: "Editing Outline" });
    const back = bar.getByRole("button", { name: /^Back to block editing/ });
    // From the bar's State switch, moving by Tab alone.
    await bar.getByRole("button", { name: /^State: / }).focus();
    for (let presses = 0; presses < 12; presses += 1) {
      if (await back.evaluate(element => element === document.activeElement)) {
        break;
      }
      await page.keyboard.press("Tab");
    }
    await expect(back).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(bar).toHaveCount(0);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`passes the accessibility check with the sample shown, ${theme}`, async ({
      page,
    }) => {
      await openEditorWith(page, [heading], heading.id);
      if (theme === "dark") {
        await gotoAdmin(page, "/singles/homepage", "dark");
        await page
          .locator(PAGE_BUILDER_CARD)
          .getByRole("link", { name: OPEN_BUILDER_ACTION })
          .click();
      }
      await editOutline(page);
      await expect(sampleRegion(page)).toBeVisible();
      await expectNoAxeViolations(page, { include: ".nx-look-inspector" });
    });
  }

  test("a shared style opens in the style editor from Styles, drawn on a Box with a heading and text", async ({
    page,
  }) => {
    await storeClasses(page.request, [...before, CARD_LOOK]);
    await openEditorWith(page, [heading], heading.id);
    await openStyles(page);
    await sharedRow(page, "Card look").click();
    const bar = page.getByRole("group", { name: "Editing Card look" });
    await expect(bar).toContainText(
      "Changes every block using Card look, on every page"
    );
    const frame = page.frameLocator(
      'iframe[title="Sample of Card look in each state"]'
    );
    const box = frame
      .locator('[data-sample-state="base"] [data-nx-node]')
      .first();
    await expect(box.locator("h2")).toHaveText("A section title");
    await expect(box.locator("p")).toHaveText("A paragraph of text.");
    expect(
      await box.evaluate(element => getComputedStyle(element).opacity)
    ).toBe("0.6");
    // Back from the keyboard, as a block style's editor goes back.
    await bar.getByRole("button", { name: /^Back to block editing/ }).focus();
    await page.keyboard.press("Enter");
    await expect(bar).toHaveCount(0);
  });

  test("Duplicate in a shared style's ⋯ menu makes a copy, and one Undo takes it away", async ({
    page,
  }) => {
    const copy: Stored = { label: "Card look copy" };
    await storeClasses(page.request, [
      ...before,
      CARD_LOOK,
      // A copy's name already taken: the next one is made.
      { ...CARD_LOOK, id: "e2e-card-copy", slug: "card-look-copy", ...copy },
    ]);
    await openEditorWith(page, [heading], heading.id);
    await openStyles(page);
    await page
      .getByRole("button", { name: "More actions for Card look", exact: true })
      .click();
    const made = styleWrite(page);
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await made;
    const copies = async () =>
      (await storedClasses(page.request)).filter(entry =>
        String(entry.label).startsWith("Card look copy")
      );
    await expect
      .poll(async () =>
        (await copies()).map(entry => [entry.label, entry.slug])
      )
      .toEqual([
        ["Card look copy", "card-look-copy"],
        ["Card look copy 2", "card-look-copy-2"],
      ]);

    const undone = styleWrite(page);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await undone;
    await expect.poll(async () => (await copies()).length).toBe(1);
  });
});
