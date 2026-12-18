/**
 * A component's ⋯ menu in the builder's Components panel, in the real editor.
 *
 * What each asserts, and the broken version it rules out:
 *
 * - Each row's ⋯ holds Edit, Rename, Duplicate, Where it's used and Delete,
 *   in that order. A menu missing an item, or one ordered otherwise, fails.
 * - On a component two pages use, Where it's used and Delete say "2 pages",
 *   Delete opens the list of those pages, and the component stays. A Delete
 *   that deleted, or a count that disagreed with the Components list's, fails.
 * - Rename shows the new name in the panel, and Duplicate lists a copy. A
 *   rename or copy the panel never read again fails.
 * - A component nothing uses is deleted from the menu, after the dialog's
 *   confirmation. A delete refused for an unused component fails.
 * - The menu and its dialogs meet WCAG 2.2 AA in light and dark.
 *
 * Each test makes its own components and pages, named uniquely, so no lock is
 * needed.
 *
 * @module tests/builder-component-menu
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { settleTransitions } from "./support/axe-scan.mjs";
import { test } from "./support/test";

const COMPONENTS = "/admin/api/collections/components/entries";
const PAGES = "/admin/api/collections/pages/entries";
const INSTANCE = "nextly/component-instance";
const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

function stamp(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Fail with the server's words rather than a bare status. */
async function idOf(
  response: Awaited<ReturnType<APIRequestContext["post"]>>,
  what: string
): Promise<string> {
  expect(response.ok(), `${what}: ${await response.text()}`).toBe(true);
  return ((await response.json()) as { item: { id: string } }).item.id;
}

/** A published component holding one heading; answers its id. */
async function createComponent(
  request: APIRequestContext,
  title: string
): Promise<string> {
  return idOf(
    await request.post(COMPONENTS, {
      data: {
        title,
        slug: `menu-${stamp()}`,
        status: "published",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [
            {
              id: "inside",
              type: "core/heading",
              version: 1,
              props: { text: `Inside ${title}`, level: "h2" },
            },
          ],
        },
      },
    }),
    `creating ${title}`
  );
}

/** A page placing the component, or empty; answers its id and title. */
async function createPage(
  request: APIRequestContext,
  componentId?: string
): Promise<{ id: string; title: string }> {
  const title = `Menu page ${stamp()}`;
  const id = await idOf(
    await request.post(PAGES, {
      data: {
        title,
        slug: `menu-page-${stamp()}`,
        status: "published",
        content: {
          formatVersion: 1,
          kind: "page",
          nodes:
            componentId === undefined
              ? []
              : [
                  {
                    id: "placed",
                    type: INSTANCE,
                    version: 1,
                    props: { componentId },
                  },
                ],
        },
      },
    }),
    "creating a page"
  );
  return { id, title };
}

async function openComponents(page: Page, pageId: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${pageId}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const item = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Components", exact: true });
  if ((await item.getAttribute("aria-pressed")) !== "true") await item.click();
  await expect(
    page.getByRole("searchbox", { name: "Search components" })
  ).toBeVisible();
}

/** Narrow the panel to one component, so its row is the only one. */
async function search(page: Page, title: string): Promise<void> {
  await page.getByRole("searchbox", { name: "Search components" }).fill(title);
}

/** Open a row's ⋯ menu; answers the menu. */
async function openMenu(page: Page, title: string) {
  await page
    .getByRole("button", { name: `More actions for ${title}`, exact: true })
    .click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}

test.describe("A component's ⋯ menu in the Components panel", () => {
  test("holds Edit, Rename, Duplicate, Where it's used and Delete", async ({
    page,
  }) => {
    const title = `Menu ${stamp()}`;
    await createComponent(page.request, title);
    const editing = await createPage(page.request);
    await openComponents(page, editing.id);
    await search(page, title);

    const menu = await openMenu(page, title);

    await expect(menu.getByRole("menuitem")).toHaveText([
      "Edit",
      "Rename",
      "Duplicate",
      // An unused component's says so once its pages are counted.
      /^(Where it's used|Not used$)/,
      /^Delete/,
    ]);
  });

  test("says a component two pages use is used on 2 pages, and its Delete opens that list and deletes nothing", async ({
    page,
  }) => {
    const title = `Used ${stamp()}`;
    const id = await createComponent(page.request, title);
    const first = await createPage(page.request, id);
    const second = await createPage(page.request, id);
    const editing = await createPage(page.request);
    await openComponents(page, editing.id);
    await search(page, title);

    const menu = await openMenu(page, title);
    await expect(
      menu.getByRole("menuitem", { name: "Where it's used (2 pages)" })
    ).toBeVisible({ timeout: 30_000 });
    await menu
      .getByRole("menuitem", { name: "Delete · used on 2 pages" })
      .click();

    const dialog = page.getByRole("alertdialog", { name: "Where it's used" });
    await expect(dialog).toContainText("is used on 2 pages", {
      timeout: 120_000,
    });
    await expect(dialog.getByRole("link", { name: first.title })).toBeVisible();
    await expect(
      dialog.getByRole("link", { name: second.title })
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Delete component" })
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    expect((await page.request.get(`${COMPONENTS}/${id}`)).status()).toBe(200);
  });

  test("renames a component and duplicates it, both shown in the panel", async ({
    page,
  }) => {
    const title = `Rename ${stamp()}`;
    await createComponent(page.request, title);
    const editing = await createPage(page.request);
    await openComponents(page, editing.id);
    await search(page, title);

    await (await openMenu(page, title))
      .getByRole("menuitem", { name: "Rename" })
      .click();
    const renamed = `${title} renamed`;
    const dialog = page.getByRole("dialog", { name: "Rename component" });
    await dialog.getByRole("textbox", { name: "Name" }).fill(renamed);
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page
        .locator(".nx-components-panel")
        .getByRole("button", { name: renamed, exact: true })
    ).toBeVisible({ timeout: 30_000 });

    await (await openMenu(page, renamed))
      .getByRole("menuitem", { name: "Duplicate" })
      .click();
    await expect(
      page
        .locator(".nx-components-panel")
        .getByRole("button", { name: `${renamed} copy`, exact: true })
    ).toBeVisible({ timeout: 30_000 });
  });

  test("deletes a component nothing uses", async ({ page }) => {
    const title = `Unused ${stamp()}`;
    const id = await createComponent(page.request, title);
    const editing = await createPage(page.request);
    await openComponents(page, editing.id);
    await search(page, title);

    await (await openMenu(page, title))
      .getByRole("menuitem", { name: "Delete", exact: true })
      .click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Nothing uses", { timeout: 120_000 });
    await dialog.getByRole("button", { name: "Delete component" }).click();
    await expect(
      page.getByRole("alertdialog", { name: "Component deleted" })
    ).toBeVisible({ timeout: 120_000 });
    await page.getByRole("button", { name: "Done" }).click();

    expect((await page.request.get(`${COMPONENTS}/${id}`)).status()).toBe(404);
    await expect(
      page
        .locator(".nx-components-panel")
        .getByRole("button", { name: title, exact: true })
    ).toHaveCount(0, { timeout: 30_000 });
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`meets WCAG 2.2 AA in the menu and where it's used (${scheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      const title = `Contrast ${stamp()}`;
      const id = await createComponent(page.request, title);
      await createPage(page.request, id);
      const editing = await createPage(page.request);
      await openComponents(page, editing.id);
      await search(page, title);

      await openMenu(page, title);
      await settleTransitions(page);
      const onMenu = await new AxeBuilder({ page })
        .include('[role="menu"]')
        .withTags(AA_TAGS)
        .analyze();
      expect(onMenu.violations).toEqual([]);

      await page
        .getByRole("menu")
        .getByRole("menuitem", { name: /^Where it's used/ })
        .click();
      const dialog = page.getByRole("alertdialog", { name: "Where it's used" });
      await expect(dialog).toContainText("is used on", { timeout: 120_000 });
      await settleTransitions(page);
      const onDialog = await new AxeBuilder({ page })
        .include('[role="alertdialog"]')
        .withTags(AA_TAGS)
        .analyze();
      expect(onDialog.violations).toEqual([]);
    });
  }
});
