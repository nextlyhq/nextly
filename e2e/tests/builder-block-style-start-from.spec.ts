/**
 * "Start from:" when making a block style, in the builder, as an author uses
 * it.
 *
 * - "New button style" asks for a name and what to start from: every Button
 *   style and Blank, the default chosen.
 * - "Ghost" made from Outline stores Outline's values as its own and opens
 *   in the style editor; one made from Blank stores no values, so the
 *   button's base style shows.
 * - The same is done from the keyboard alone.
 * - The editor passes the accessibility scan in light and dark.
 * - A role that may read Design but not change it is offered no New card,
 *   and its write of a new block style is refused.
 *
 * Safe to write against: the suite owns its database. The homepage and the
 * site's stored styles are put back after each test.
 *
 * @module builder-block-style-start-from.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import {
  emptyHomepage,
  OPEN_BUILDER_ACTION,
  openEditorWith,
  PAGE_BUILDER_CARD,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { openDesignGroup } from "./support/design-groups";
import {
  PAGE_EDITOR_PERMISSIONS,
  signInAsLimitedUser,
} from "./support/limited-user";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { writeHeaders } from "./support/usage-count";

test.describe.configure({ lock: [LOCK.homepage, LOCK.siteStyle] });

const SITE_STYLE = "/admin/api/singles/site-style";
const PAGES = "/admin/api/collections/pages/entries";

/** Every side of a box at one value, as the built-in styles write it. */
const sides = (value: string) => ({
  blockStart: value,
  blockEnd: value,
  inlineStart: value,
  inlineEnd: value,
});

/** The built-in Outline button style's values, as the block supplies them. */
const OUTLINE_VALUES = {
  base: {
    base: {
      backgroundColor: "transparent",
      color: { $token: "color.primary" },
      border: {
        width: sides("1px"),
        style: "solid",
        color: { $token: "color.primary" },
      },
    },
  },
};

/** A button block. */
function button(id: string, label: string) {
  return { id, type: "core/button", version: 1, props: { label } };
}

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
  expect(
    stored.ok(),
    `storing the block styles: ${stored.status()} ${await stored.text()}`
  ).toBe(true);
}

/** The next stored write of the site style. */
function styleWrite(page: Page) {
  return page.waitForResponse(
    response =>
      new URL(response.url()).pathname === SITE_STYLE &&
      ["PATCH", "PUT"].includes(response.request().method()) &&
      response.ok()
  );
}

const blockStyles = (page: Page) =>
  page.getByRole("region", { name: "Block styles" });

/** Open the Design panel on its Styles tab, Button's cards open. */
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
  await expect(panel).toBeVisible();
  const tab = panel.getByRole("tab", { name: /^Styles/ });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(blockStyles(page)).toBeVisible();
  await openDesignGroup(blockStyles(page), "Button");
}

/** The "New button style" editor and its parts. */
function newStyleEditor(page: Page) {
  const dialog = page.getByRole("dialog", { name: "New button style" });
  return {
    dialog,
    name: dialog.getByRole("textbox", { name: "Name" }),
    starts: dialog.getByRole("group", { name: "Start from:" }),
    start: (name: string) => dialog.getByRole("radio", { name, exact: true }),
    create: dialog.getByRole("button", { name: "Create style" }),
  };
}

/** A stored style by its name. */
async function storedNamed(
  api: APIRequestContext,
  label: string
): Promise<Stored | undefined> {
  return (await storedClasses(api)).find(entry => entry.label === label);
}

test.describe("Start from, when making a block style", () => {
  test.describe.configure({ timeout: 180_000 });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await storeClasses(page.request, []);
  });
  test.afterEach(async ({ page }) => {
    await emptyHomepage(page);
    await storeClasses(page.request, []);
  });

  test('lists every Button style and Blank, the default chosen, and makes "Ghost" from Outline', async ({
    page,
  }) => {
    await openEditorWith(page, [button("sf-plain", "Plain")], "sf-plain");
    await openStyles(page);
    await blockStyles(page)
      .getByRole("button", { name: "New button style" })
      .click();
    const editor = newStyleEditor(page);
    await expect(editor.name).toBeFocused();
    await expect(editor.name).toHaveAttribute("placeholder", "e.g. Ghost");
    // The built-in link-drawn style, named Link style as the block names it.
    await expect(editor.starts.getByRole("radio")).toHaveCount(5);
    for (const name of [
      "Primary",
      "Secondary",
      "Outline",
      "Link style",
      "Blank",
    ]) {
      await expect(editor.start(name)).toBeVisible();
    }
    await expect(editor.start("Primary")).toBeChecked();

    await editor.name.fill("Ghost");
    await editor.start("Outline").check();
    const saved = styleWrite(page);
    await editor.create.click();
    await saved;
    await expect(editor.dialog).toHaveCount(0);

    // Opened in the style editor, its card chosen.
    await expect(
      page.getByRole("group", { name: "Editing Ghost" })
    ).toBeVisible();
    await expect(
      blockStyles(page).getByRole("button", { name: /^Ghost(,|$)/ })
    ).toHaveAttribute("aria-pressed", "true");
    // Stored as the site's own Button style, with Outline's values and none
    // of its marks.
    const ghost = await storedNamed(page.request, "Ghost");
    expect(ghost).toMatchObject({
      slug: "button-ghost",
      blockType: "core/button",
      styles: OUTLINE_VALUES,
    });
    expect(ghost?.starred).toBeUndefined();
    expect(ghost?.id).not.toBe("look:core/button:outline");
  });

  test("makes one from Blank: no values of its own, so the button's base style shows", async ({
    page,
  }) => {
    await openEditorWith(page, [button("sf-plain", "Plain")], "sf-plain");
    await openStyles(page);
    await blockStyles(page)
      .getByRole("button", { name: "New button style" })
      .click();
    const editor = newStyleEditor(page);
    await expect(
      editor.dialog.getByText(
        "No values of its own. The button’s base style shows."
      )
    ).toBeVisible();
    await editor.name.fill("Bare");
    await editor.start("Blank").check();
    const saved = styleWrite(page);
    await editor.create.click();
    await saved;
    await expect(
      page.getByRole("group", { name: "Editing Bare" })
    ).toBeVisible();
    const bare = await storedNamed(page.request, "Bare");
    expect(bare).toMatchObject({ blockType: "core/button" });
    // No values of its own at all.
    expect(bare?.styles).toEqual({});

    // Its card draws the button as its base draws it, as the own style's
    // does: nothing of its own is laid over.
    const fillOf = (name: RegExp) =>
      blockStyles(page)
        .getByRole("button", { name })
        .locator(".nx-look-tile__specimen")
        .first()
        .evaluate(element => {
          const drawn = getComputedStyle(element);
          return [drawn.backgroundColor, drawn.color, drawn.borderTopWidth];
        });
    expect(await fillOf(/^Bare(,|$)/)).toEqual(await fillOf(/^Primary(,|$)/));
  });

  test("makes a style from Outline from the keyboard alone, and Escape puts the editor down", async ({
    page,
  }) => {
    await openEditorWith(page, [button("sf-plain", "Plain")], "sf-plain");
    await openStyles(page);
    const card = blockStyles(page).getByRole("button", {
      name: "New button style",
    });
    await card.focus();
    await page.keyboard.press("Enter");
    const editor = newStyleEditor(page);
    await expect(editor.name).toBeFocused();

    // Escape closes it, back on the card, having made nothing.
    await page.keyboard.press("Escape");
    await expect(editor.dialog).toHaveCount(0);
    await expect(card).toBeFocused();
    expect(await storedClasses(page.request)).toEqual([]);

    await page.keyboard.press("Enter");
    await expect(editor.name).toBeFocused();
    await page.keyboard.type("Keyed ghost");
    // Into the starts, on the chosen one, then down to Outline.
    await page.keyboard.press("Tab");
    await expect(editor.start("Primary")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(editor.start("Outline")).toBeFocused();
    await expect(editor.start("Outline")).toBeChecked();
    // Shift+Tab back to the name, and Enter creates.
    await page.keyboard.press("Shift+Tab");
    await expect(editor.name).toBeFocused();
    const saved = styleWrite(page);
    await page.keyboard.press("Enter");
    await saved;
    await expect(
      page.getByRole("group", { name: "Editing Keyed ghost" })
    ).toBeVisible();
    expect(await storedNamed(page.request, "Keyed ghost")).toMatchObject({
      styles: OUTLINE_VALUES,
    });
  });

  test("passes the accessibility scan in light and dark", async ({ page }) => {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openEditorWith(page, [button("sf-plain", "Plain")], "sf-plain");
      if (theme === "dark") {
        await gotoAdmin(page, "/singles/homepage", "dark");
        await page
          .locator(PAGE_BUILDER_CARD)
          .getByRole("link", { name: OPEN_BUILDER_ACTION })
          .click();
      }
      await openStyles(page);
      await expectNoAxeViolations(page, { include: ".nx-block-styles" });
      await blockStyles(page)
        .getByRole("button", { name: "New button style" })
        .click();
      await expect(newStyleEditor(page).name).toBeFocused();
      await expectNoAxeViolations(page, {
        include: ".nx-block-styles__start",
      });
      await page.keyboard.press("Escape");
    }
  });
});

/**
 * Design's update permission withheld: no New card is offered, and the
 * write that would make a block style is refused.
 */
test("a role that may read Design but not change it can't make a block style", async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const baseURL = test.info().project.use.baseURL ?? "";
  await storeClasses(page.request, []);
  const reader = await signInAsLimitedUser(browser, page.request, baseURL, [
    "read-pages",
    "update-pages",
    ...PAGE_EDITOR_PERMISSIONS,
    "read-components",
    "read-site-style",
  ]);
  try {
    const created = await page.request.post(PAGES, {
      data: {
        title: "Start from read-only",
        slug: `start-from-read-only-${Date.now()}`,
        content: {
          formatVersion: 1,
          kind: "page",
          nodes: [button("sf-ro", "Read only")],
        },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const pageId = ((await created.json()) as { item: { id: string } }).item.id;
    const view = await reader.context.newPage();
    await view.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(view, `/collections/pages/${pageId}/builder?field=content`);
    await expect(view.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 30_000,
    });
    await openStyles(view);
    await expect(
      blockStyles(view).getByRole("button", { name: /^New .* style$/ })
    ).toHaveCount(0);

    // The write "Create style" makes: a new Button style from Outline's
    // values. Taken from a Design manager (the control, put back after);
    // refused, as forbidden, from the reader.
    const ghost = {
      id: "e2e-start-from-ghost",
      slug: "button-ghost",
      label: "Ghost",
      orderIndex: 100,
      blockType: "core/button",
      styles: OUTLINE_VALUES,
    };
    const data = { classes: [ghost], _overwrite: true };
    const allowed = await page.request.patch(SITE_STYLE, { data });
    expect(allowed.ok(), await allowed.text()).toBe(true);
    await storeClasses(page.request, []);
    const refused = await reader.context.request.patch(SITE_STYLE, {
      headers: await writeHeaders(reader.context.request),
      data,
    });
    expect(refused.status(), await refused.text()).toBe(403);
    expect(await storedClasses(page.request)).toEqual([]);
  } finally {
    await reader.context.close();
    await storeClasses(page.request, []);
  }
});
