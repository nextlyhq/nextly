/**
 * The builder's left bar, in a browser: five panels and its foot, Add's two
 * tabs and its line for components, Components' tabs, and the gear.
 *
 * What each asserts, and the broken version it rules out:
 *
 * - The bar holds Add, Layers, Pages, Components and Design, then Settings
 *   and Help at its foot, each an icon with no word drawn under it, and a
 *   pointer resting on one shows its name and its key. A sixth panel, a
 *   visible label, or a tooltip without the key fails.
 * - Add has the tabs Blocks and Sections, Sections naming how many sections
 *   it lists, and Blocks lists no component. A count that is not the
 *   Sections tab's own tiles, or a component tile among the blocks, fails.
 * - A search in Add for a component says how many match, and "Open
 *   Components" opens Components on that search. A link that opens the panel
 *   on an empty search fails.
 * - Components has All, Headers, Footers and Other, a header listed under
 *   Headers, and All the sum of the other three.
 * - The gear opens the site's Settings (General, Screen sizes, Code), not
 *   the page's.
 *
 * Each test makes its own page and components, named uniquely, so no lock is
 * needed.
 *
 * @module tests/builder-left-bar.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { pageSettingsDialog, siteSettings } from "./support/settings-doors";
import { test } from "./support/test";

const COMPONENTS = "/admin/api/collections/components/entries";
const PAGES = "/admin/api/collections/pages/entries";

function stamp(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A published component of one heading, made for `area` if given; its id. */
async function createComponent(
  request: APIRequestContext,
  title: string,
  area?: "header" | "footer"
): Promise<string> {
  const created = await request.post(COMPONENTS, {
    data: {
      title,
      slug: `left-bar-${stamp()}`,
      status: "published",
      ...(area === undefined ? {} : { area }),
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
  });
  expect(created.ok(), `creating ${title}: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** A draft page holding one heading; its id. */
async function createPage(request: APIRequestContext): Promise<string> {
  const t = stamp();
  const created = await request.post(PAGES, {
    data: {
      title: `Left bar ${t}`,
      slug: `left-bar-${t}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "00000000-0000-4000-8000-00000000f001",
            type: "core/heading",
            version: 1,
            props: { text: "Left bar heading", level: "h2" },
          },
        ],
      },
    },
  });
  expect(created.ok(), `creating the page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

function bar(page: Page) {
  return page.getByRole("navigation", { name: "Editor panels" });
}

function railButton(page: Page, name: string) {
  return bar(page).getByRole("button", { name, exact: true });
}

/** Open a rail panel unless it is open already; the rail item is a toggle. */
async function openPanel(page: Page, name: string): Promise<void> {
  const item = railButton(page, name);
  if ((await item.getAttribute("aria-pressed")) !== "true") await item.click();
  await expect(item).toHaveAttribute("aria-pressed", "true");
}

test.describe("the builder's left bar", () => {
  test.describe.configure({ timeout: 180_000 });

  test("keeps five panels and Settings and Help at its foot, icons named by tooltips with their keys", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);

    const lists = bar(page).getByRole("list");
    await expect(lists).toHaveCount(2);
    const names = async (index: number) =>
      lists
        .nth(index)
        .getByRole("button")
        .evaluateAll(buttons =>
          buttons.map(button => button.getAttribute("aria-label"))
        );
    expect(await names(0)).toEqual([
      "Add",
      "Layers",
      "Pages",
      "Components",
      "Design",
    ]);
    expect(await names(1)).toEqual(["Settings", "Help"]);
    // Icons alone: no word is drawn in the bar.
    expect((await bar(page).innerText()).trim()).toBe("");

    // A pointer resting on an item names it, with its key.
    await railButton(page, "Layers").hover();
    const tip = page.getByRole("tooltip");
    await expect(tip).toBeVisible();
    await expect(tip).toContainText("Layers");
    await expect(tip.locator("kbd")).toHaveText("L");
    // Away from the bar first, so Layers' tooltip closes.
    await page.getByRole("region", { name: "Canvas" }).hover();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await railButton(page, "Settings").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Settings");
  });

  test("Add has Blocks and Sections, Sections counted, and a search for a component opens Components on it", async ({
    page,
  }) => {
    const title = `Masthead ${stamp()}`;
    await createComponent(page.request, title);
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await openPanel(page, "Add");

    const tabs = page.locator(".nx-insert-panel").getByRole("tab");
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(0)).toHaveAccessibleName("Blocks");
    await expect(tabs.nth(1)).toHaveAccessibleName(/^Sections, \d+$/);
    // No component tile among the blocks, the new one included.
    const listbox = page.locator(".nx-insert-panel").getByRole("listbox");
    await expect(listbox.getByRole("option").first()).toBeVisible();
    await expect(listbox.locator('[data-kind="component"]')).toHaveCount(0);

    // The count is the Sections tab's own tiles.
    const named = (await tabs.nth(1).getAttribute("aria-label")) ?? "";
    const count = Number(named.replace(/^Sections, /, ""));
    await tabs.nth(1).click();
    await expect(
      page.getByRole("combobox", { name: "Add a section" })
    ).toBeVisible();
    await expect(
      page.locator(".nx-insert-panel").getByRole("option")
    ).toHaveCount(count);

    // Back on Blocks, a search for the component says one matches.
    await tabs.nth(0).click();
    const search = page.getByRole("combobox", { name: "Insert a block" });
    await search.fill(title);
    const line = page.locator("[data-components-line]");
    await expect(line).toHaveText("1 component matches · Open Components");
    await expect(listbox.locator('[data-kind="component"]')).toHaveCount(0);
    await line.getByRole("button", { name: "Open Components" }).click();

    // Components, opened on that search, lists it.
    await expect(railButton(page, "Components")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const componentsSearch = page.getByRole("searchbox", {
      name: "Search components",
    });
    await expect(componentsSearch).toHaveValue(title);
    await expect(componentsSearch).toBeFocused();
    await expect(
      page
        .locator(".nx-components-panel")
        .getByRole("button", { name: title, exact: true })
    ).toBeVisible();
  });

  test("Components has All, Headers, Footers and Other, a header under Headers", async ({
    page,
  }) => {
    const title = `Top bar ${stamp()}`;
    await createComponent(page.request, title, "header");
    const id = await createPage(page.request);
    await openBuilder(page, id);
    await openPanel(page, "Components");

    const panel = page.locator(".nx-components-panel");
    const tabs = panel.getByRole("tab");
    await expect(tabs).toHaveCount(4);
    await expect(tabs.nth(0)).toHaveAccessibleName(/^All, \d+$/);
    const counts = await tabs.evaluateAll(each =>
      each.map(tab => {
        const [name, count] = (tab.getAttribute("aria-label") ?? "").split(
          ", "
        );
        return { name, count: Number(count) };
      })
    );
    expect(counts.map(tab => tab.name)).toEqual([
      "All",
      "Headers",
      "Footers",
      "Other",
    ]);
    // Every component is in exactly one of Headers, Footers and Other.
    expect(counts[0]!.count).toBe(
      counts[1]!.count + counts[2]!.count + counts[3]!.count
    );

    await panel.getByRole("tab", { name: /^Headers/ }).click();
    await page
      .getByRole("searchbox", { name: "Search components" })
      .fill(title);
    await expect(
      panel.getByRole("button", { name: title, exact: true })
    ).toBeVisible();
    await panel.getByRole("tab", { name: /^Other/ }).click();
    await expect(
      panel.getByRole("button", { name: title, exact: true })
    ).toHaveCount(0);
  });

  test("the gear opens the site's Settings, not the page's", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await openBuilder(page, id);

    await railButton(page, "Settings").click();
    const dialog = siteSettings(page);
    await expect(dialog).toBeVisible();
    // The site's tabs, General first.
    await expect(dialog.getByRole("tab").first()).toHaveText("General");
    for (const tab of ["Screen sizes", "Code"]) {
      await expect(dialog.getByRole("tab", { name: tab })).toBeVisible();
    }
    await expect(pageSettingsDialog(page)).toHaveCount(0);
  });
});
