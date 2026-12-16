/**
 * The page's own settings in the right panel: shown with nothing selected,
 * never a dead note, and beside a selected block by "Page settings | Block",
 * with the block still selected. Its rows edit the same fields Details does,
 * the top bar and Save follow at once, and the panel and the canvas keep
 * their size as the selection comes and goes.
 *
 * The playground runs the SEO plugin, which leaves the Page Builder's pages
 * out, so the search line says SEO is turned off for them. Without the
 * plugin the line is the builder's own, and where it edits a page's type it
 * is the plugin's own answer; the panel's and the plugin's component tests
 * cover both, and builder-seo-tab.spec.ts the latter.
 *
 * @module tests/builder-page-settings-panel.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import {
  canvasRoot,
  clearSelection,
  pressSave,
  selection,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import {
  openPageSettings,
  pageDetails,
  showPage,
} from "./support/settings-doors";
import { test } from "./support/test";

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** A page of its own, so no other spec meets its title or address. */
async function seedPage(
  page: Page,
  name: string
): Promise<{
  id: string;
  title: string;
  slug: string;
}> {
  await gotoAdmin(page, "/");
  const title = `${name} ${STAMP}`;
  const slug = `${name.toLowerCase().replaceAll(" ", "-")}-${STAMP}`;
  const made = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title,
      slug,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "lead",
            type: "core/heading",
            version: 1,
            props: { text: "Our plans", level: "h2" },
          },
        ],
      },
    },
  });
  expect(made.ok(), `creating the page: ${made.status()}`).toBe(true);
  const id = ((await made.json()) as { item: { id: string } }).item.id;
  return { id, title, slug };
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
}

const inspector = (page: Page): Locator =>
  page.getByRole("complementary", { name: "Right panel" });

const pageSettings = (page: Page): Locator =>
  inspector(page).getByRole("region", { name: "Page settings" });

const heading = async (page: Page): Promise<Locator> =>
  (await canvasRoot(page)).getByText("Our plans");

/** Esc until nothing is selected, as an author leaves a block. */
async function deselect(page: Page): Promise<void> {
  for (let press = 0; press < 4; press += 1) {
    if ((await selection(page)).length === 0) return;
    await page.keyboard.press("Escape");
  }
  await expect.poll(() => selection(page)).toEqual([]);
}

/** The page as stored, its draft included, as the entry form reads it. */
async function storedTitle(page: Page, id: string): Promise<unknown> {
  const read = (await (
    await page.request.get(
      `${API}/collections/pages/entries/${id}?depth=0&draft=true&status=all`
    )
  ).json()) as { item?: { title?: unknown }; title?: unknown };
  return (read.item ?? read).title;
}

test("with nothing selected, the right panel shows the page's settings", async ({
  page,
  context,
}) => {
  const seeded = await seedPage(page, "Settings panel");
  await openBuilder(page, seeded.id);
  await clearSelection(page);

  const panel = pageSettings(page);
  await expect(panel).toBeVisible();
  await expect(inspector(page)).not.toContainText("Select a block");
  await expect(panel.getByRole("textbox", { name: "Title" })).toHaveValue(
    seeded.title
  );
  await expect(panel.getByRole("textbox", { name: "Page URL" })).toHaveValue(
    seeded.slug
  );
  await expect(panel.getByRole("combobox", { name: "Header" })).toBeVisible();
  await expect(panel.getByRole("combobox", { name: "Footer" })).toBeVisible();
  // The SEO plugin is installed and leaves these pages out, so the line says
  // so, and says nothing that could stand for the plugin's.
  const search = panel.getByRole("region", { name: "Search results" });
  await expect(search.getByText("SEO is turned off for Pages.")).toBeVisible();
  await expect(search.getByText(/^Built from the page/)).toHaveCount(0);
  await expect(
    panel.getByRole("region", { name: "Publishing" }).getByText("Not scheduled")
  ).toBeVisible();

  // Copy puts the page's address on the clipboard.
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await panel
    .getByRole("button", { name: `Copy address /${seeded.slug}` })
    .click();
  await expect(
    panel.getByRole("button", { name: "Address copied" })
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `/${seeded.slug}`
  );

  // No way from here to a dialog of the page's fields: they are in Details.
  await expect(
    panel.getByRole("button", { name: /^All .* settings…$/ })
  ).toHaveCount(0);
  await openPageSettings(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    pageDetails(page).getByRole("textbox", { name: "Title", exact: true })
  ).toHaveValue(new RegExp(STAMP));
  await showPage(page);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible();
});

test("with a block selected, the panel goes to the page's settings and back with the block still selected", async ({
  page,
}) => {
  const seeded = await seedPage(page, "Beside a block");
  await openBuilder(page, seeded.id);
  await clearSelection(page);

  const choice = inspector(page).getByRole("group", { name: "Panel shows" });
  const settings = choice.getByRole("button", { name: "Page settings" });
  const block = choice.getByRole("button", { name: "Block" });
  await expect(settings).toHaveAttribute("aria-pressed", "true");
  await expect(block).toHaveAttribute("aria-disabled", "true");

  await (await heading(page)).click();
  await expect(block).toHaveAttribute("aria-pressed", "true");
  await expect(
    inspector(page).getByRole("tab", { name: "Content" })
  ).toBeVisible();
  await expect(pageSettings(page)).toHaveCount(0);

  await settings.click();
  await expect(
    pageSettings(page).getByRole("textbox", { name: "Title" })
  ).toHaveValue(seeded.title);
  await expect(
    inspector(page).getByRole("tab", { name: "Content" })
  ).toBeHidden();
  expect(await selection(page)).toEqual(["lead"]);

  await block.click();
  await expect(
    inspector(page).getByRole("tab", { name: "Content" })
  ).toBeVisible();
  expect(await selection(page)).toEqual(["lead"]);
});

test("a rename in the panel is the page's title everywhere, saved with its draft", async ({
  page,
}) => {
  const seeded = await seedPage(page, "Renamed in panel");
  await openBuilder(page, seeded.id);
  await clearSelection(page);

  // Nothing to save yet.
  const end = page.locator('[data-topbar="end"]');
  await expect(end.getByRole("button", { name: "Saved" })).toBeVisible();

  const renamed = `Plans ${STAMP}`;
  await pageSettings(page)
    .getByRole("textbox", { name: "Title" })
    .fill(renamed);

  // The top bar follows at once, and there is something to save.
  await expect(
    page
      .locator('[data-topbar="start"]')
      .getByRole("button", { name: `${renamed}: switch page` })
  ).toBeVisible();
  await expect(end.getByRole("button", { name: "Saved" })).toHaveCount(0);
  const save = end.getByRole("button", { name: /^Save( draft)?$/ }).first();
  await expect(save).toBeEnabled();
  await expect(save).not.toHaveAttribute("aria-disabled", "true");

  // Details shows the same value.
  await openPageSettings(page);
  await expect(
    pageDetails(page).getByRole("textbox", { name: "Title", exact: true })
  ).toHaveValue(renamed);
  await showPage(page);

  await pressSave(page);
  await expect(end.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect
    .poll(() => storedTitle(page, seeded.id), { timeout: 15_000 })
    .toBe(renamed);
});

test("the panel and the canvas keep their size as the selection comes and goes", async ({
  page,
}) => {
  const seeded = await seedPage(page, "Steady panel");
  await openBuilder(page, seeded.id);
  await clearSelection(page);

  const frame = page.locator("[data-nx-canvas-frame-box]");
  const sizes = async () => {
    const canvas = await frame.boundingBox();
    const side = await inspector(page).boundingBox();
    return {
      canvas: canvas === null ? null : Math.round(canvas.width),
      panel: side === null ? null : Math.round(side.width),
    };
  };
  const before = await sizes();
  expect(before.canvas).not.toBeNull();
  expect(before.panel).not.toBeNull();

  for (let round = 0; round < 3; round += 1) {
    await (await heading(page)).click();
    await expect(
      inspector(page).getByRole("tab", { name: "Content" })
    ).toBeVisible();
    expect(await sizes()).toEqual(before);
    // Beside the block, the page's settings keep it too.
    await inspector(page)
      .getByRole("group", { name: "Panel shows" })
      .getByRole("button", { name: "Page settings" })
      .click();
    await expect(pageSettings(page)).toBeVisible();
    expect(await sizes()).toEqual(before);
    await deselect(page);
    await expect(pageSettings(page)).toBeVisible();
    expect(await sizes()).toEqual(before);
  }
});
