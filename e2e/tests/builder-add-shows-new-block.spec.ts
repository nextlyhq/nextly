/**
 * Adding a block from Add, in the real editor: what the pointer carries
 * while a block is dragged, and how the editor shows the block it added.
 *
 * What each asserts, and the broken version it rules out:
 *
 * - Dragging a Heading from Add over the canvas draws a preview with its
 *   name at the pointer, and none once it is dropped. A drag that moved only
 *   the cursor, or a preview left behind after the drop, fails it.
 * - A List added inside a Hero whose end is below the canvas's view is
 *   scrolled into view and outlined, and the right panel shows its Content
 *   tab though Advanced was chosen before. An insert that only selected the
 *   block leaves it off screen, and a panel keeping the last tab shows
 *   Advanced.
 *
 * Each test makes its own page, named uniquely, so no lock is needed.
 *
 * @module tests/builder-add-shows-new-block.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import {
  block,
  boxOf,
  layerRow,
  openLayers,
  selection,
  structure,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";

const HERO = "00000000-0000-4000-8000-00000000f001";
const FIRST = "00000000-0000-4000-8000-00000000f002";
/** The last of the Hero's 24 headings in the reveal case. */
const LAST = "00000000-0000-4000-8000-000000000023";

function stamp(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A Hero section holding `count` headings, so its end can be off screen. */
function content(count: number): unknown {
  const headings = Array.from({ length: count }, (_, index) => ({
    id:
      index === 0
        ? FIRST
        : `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    type: "core/heading",
    version: 1,
    props: { text: `Heading ${String(index + 1)}`, level: "h2" },
  }));
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: HERO,
        type: "core/section",
        version: 1,
        name: "Hero",
        props: { as: "section", contained: true },
        slots: { children: headings },
      },
    ],
  };
}

async function createPage(
  request: APIRequestContext,
  headings: number
): Promise<string> {
  const t = stamp();
  const created = await request.post(PAGES, {
    data: {
      title: `Add shows ${t}`,
      slug: `add-shows-${t}`,
      status: "draft",
      content: content(headings),
    },
  });
  expect(created.ok(), `creating the page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** Open Add unless it is open already; the rail item is a toggle. */
async function openAdd(page: Page): Promise<void> {
  const item = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true });
  if ((await item.getAttribute("aria-pressed")) !== "true") await item.click();
  await expect(
    page.getByRole("combobox", { name: "Insert a block" })
  ).toBeVisible();
}

function tile(page: Page, label: string) {
  return page.getByRole("option", { name: label, exact: true });
}

/** The right panel's tab shown, by its name. */
function shownTab(page: Page) {
  return page
    .locator(".nx-inspector__tablist")
    .getByRole("tab", { selected: true });
}

test.describe("adding a block from Add", () => {
  test.describe.configure({ timeout: 240_000 });

  test("a block dragged from Add carries its name at the pointer, until it is dropped", async ({
    page,
  }) => {
    const id = await createPage(page.request, 2);
    await openBuilder(page, id);
    await openAdd(page);

    const from = await tile(page, "Heading").boundingBox();
    if (from === null) throw new Error("[e2e] the Heading tile has no box");
    const x = from.x + from.width / 2;
    const y = from.y + from.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 24, y, { steps: 4 });
    const target = await boxOf(page, FIRST);
    const aimY = target.y + target.height * 0.8;
    await page.mouse.move(x + 24, aimY, { steps: 8 });
    await page.mouse.move(target.x + target.width / 2, aimY, { steps: 12 });

    const preview = page.locator(".nx-drag-preview");
    await expect(preview).toHaveText("Heading");
    await expect(page.locator(".nx-drop-indicator")).toHaveCount(1);
    // Beside the pointer: its corner just past where the pointer is, below
    // and to the right, rather than under the hand.
    const pointerX = target.x + target.width / 2;
    const at = await preview.boundingBox();
    if (at === null) throw new Error("[e2e] the preview has no box");
    expect(at.x).toBeGreaterThan(pointerX);
    expect(at.x - pointerX).toBeLessThan(40);
    expect(at.y).toBeGreaterThan(aimY);
    expect(at.y - aimY).toBeLessThan(40);

    await page.mouse.up();
    await expect(preview).toHaveCount(0);
  });

  test("a List added inside a Hero whose end is off screen is shown, outlined, on Content", async ({
    page,
  }) => {
    const id = await createPage(page.request, 24);
    await openBuilder(page, id);

    // The Hero selected, on its Advanced tab, as the last block worked on.
    await openLayers(page);
    await layerRow(page, HERO)
      .locator(`[data-nx-layer="${HERO}"]`)
      .first()
      .click();
    await expect.poll(() => selection(page)).toEqual([HERO]);
    await page
      .locator(".nx-inspector__tablist")
      .getByRole("tab", { name: "Advanced", exact: true })
      .click();
    await expect(shownTab(page)).toHaveText("Advanced");

    // The Hero's end is off screen: the last of its headings is below the
    // canvas's view, where a List added at its end would land unseen.
    const last = await block(page, LAST);
    await expect(last).not.toBeInViewport();

    await openAdd(page);
    await tile(page, "List").click();

    await expect.poll(() => selection(page)).not.toEqual([HERO]);
    const [added] = await selection(page);
    if (added === undefined) throw new Error("[e2e] the List is not selected");
    // Added at the Hero's end, inside it.
    await expect
      .poll(async () => (await structure(page)).at(-1))
      .toBe(`${HERO}>${added}`);
    const list = await block(page, added);
    // Wholly in view, not merely touching the canvas's edge (short of 1 by
    // the frame's subpixel scale, which measures 0.99999 for a whole block).
    await expect(list).toBeInViewport({ ratio: 0.99 });
    await expect(list).toHaveAttribute("data-nx-just-added", /^(fade|still)$/);
    await expect(shownTab(page)).toHaveText("Content");
    // Brief: the outline is taken off again.
    await expect(list).not.toHaveAttribute("data-nx-just-added", /.*/, {
      timeout: 5_000,
    });
  });
});
