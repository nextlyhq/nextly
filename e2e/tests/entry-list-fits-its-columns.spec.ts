/**
 * A list's title and address columns are capped, so a page whose title and
 * slug are long is cut with "…" rather than widening the list: Pages, with
 * its default columns, fits a 1280 px window and a wider one with its last
 * column whole and nothing to scroll across. The whole title and slug stay
 * in each cell's tooltip.
 *
 * Makes a page of its own, found by searching its unique title, so no lock
 * is needed against specs adding pages.
 *
 * @module tests/entry-list-fits-its-columns.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { created, PAGES, stamp } from "./support/builder-chrome";

/** How far the list's table reaches past its scroll box, and the box's own width. */
async function overflowOf(table: Locator): Promise<{
  scroll: number;
  client: number;
}> {
  return table.evaluate(element => {
    // The view's scroll box is the nearest one that scrolls across: the
    // table primitive's own wrapper is let overflow into it.
    let box = element.parentElement;
    while (box !== null && getComputedStyle(box).overflowX !== "auto") {
      box = box.parentElement;
    }
    const measured = box ?? element;
    return { scroll: measured.scrollWidth, client: measured.clientWidth };
  });
}

/** The Pages list, searched down to `title`, at a window width. */
async function pagesListAt(
  page: Page,
  width: number,
  title: string
): Promise<Locator> {
  await page.setViewportSize({ width, height: 900 });
  await gotoAdmin(page, "/collections/pages");
  await page.getByRole("searchbox").first().fill(title);
  const table = page.getByRole("table", { name: "Entries table" });
  await expect(
    table.getByRole("link", { name: title, exact: true })
  ).toHaveCount(1);
  return table;
}

/** The right edge of a drawn element, failing when it is not drawn. */
async function rightEdgeOf(element: Locator): Promise<number> {
  const box = await element.boundingBox();
  expect(box, "the element is drawn").not.toBeNull();
  return box === null ? 0 : box.x + box.width;
}

/** The list's last column heading is drawn whole, inside the list. */
async function expectLastColumnWhole(table: Locator): Promise<void> {
  const last = table.getByRole("columnheader").last();
  await expect(last).toBeVisible();
  expect(await rightEdgeOf(last)).toBeLessThanOrEqual(
    (await rightEdgeOf(table)) + 0.5
  );
  expect(
    await last.evaluate(cell => cell.scrollWidth <= cell.clientWidth)
  ).toBe(true);
}

/**
 * `text` is cut inside its own cell, and whole in that cell's tooltip. The
 * box holding the tooltip may hold the text in a box of its own that does
 * the cutting (the title's does), so either may be the one cut. And neither
 * reaches past its cell: a cut title drawn over the next column is not a fit.
 */
async function expectCutWithTooltip(
  table: Locator,
  text: string
): Promise<void> {
  const box = table.locator(`[data-capped-text][title="${text}"]`);
  await expect(box).toHaveCount(1);
  const { cut, past } = await box.evaluate(element => {
    const cell = element.closest("td");
    const right = (of: Element) => of.getBoundingClientRect().right;
    return {
      cut: [element, ...element.querySelectorAll("*")].some(
        each => each.scrollWidth > each.clientWidth
      ),
      past: cell === null ? Infinity : right(element) - right(cell),
    };
  });
  expect(cut, "the text is cut").toBe(true);
  expect(past, "how far it reaches past its cell").toBeLessThanOrEqual(0.5);
}

for (const width of [1280, 1568]) {
  test(`Pages fits ${String(width)} px with a long title and slug, its last column whole`, async ({
    page,
    request,
  }) => {
    const t = stamp();
    const title = `A launch page named in full, with its season, its lines and its offers, ${t}`;
    const slug = `a-launch-page-named-in-full-with-its-season-its-lines-and-its-offers-${t}`;
    await created(request, PAGES, { title, slug, status: "draft" });

    const table = await pagesListAt(page, width, title);

    // Nothing to scroll across: the scroll box names itself only when it
    // scrolls, and its content is no wider than it.
    await expect(
      page.getByRole("region", { name: "Entries table" })
    ).toHaveCount(0);
    const { scroll, client } = await overflowOf(table);
    expect(scroll).toBeLessThanOrEqual(client);

    await expectLastColumnWhole(table);
    // The title and slug are cut by their caps, each whole in its tooltip.
    await expectCutWithTooltip(table, title);
    await expectCutWithTooltip(table, slug);
  });
}
