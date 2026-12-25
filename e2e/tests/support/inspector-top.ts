/**
 * The top of the block panel, reached as an author reaches it: the panel's
 * own items (Expand all, Collapse all, Show CSS names) sit in the block's ⋯
 * menu beside its name, "Find a setting" opens from the ⌕ beside it, and the
 * block style cards open from the Style tab's "Applied style: <name> ·
 * Change" row, in a popover of their own.
 */
import { expect, type Locator, type Page } from "@playwright/test";

const inspector = (page: Page) => page.getByTestId("inspector");

/** The block's ⋯ menu in the panel, which holds the panel's items too. */
export function panelMenuButton(page: Page): Locator {
  return inspector(page).getByRole("button", { name: /^Actions for / });
}

/** Opens the block's ⋯ menu in the panel. */
export async function openPanelMenu(page: Page): Promise<void> {
  await panelMenuButton(page).click();
  await expect(page.getByRole("menu")).toBeVisible();
}

/**
 * The panel's "Find a setting" field, opening its search row from the ⌕
 * beside the block's name where it is closed: the row is not drawn until it
 * is asked for, or while a filter is in force.
 */
export async function findSettingField(page: Page): Promise<Locator> {
  const field = inspector(page).getByRole("searchbox", {
    name: "Find a setting",
  });
  if (!(await field.isVisible())) {
    await inspector(page)
      .getByRole("button", { name: "Find a setting" })
      .click();
  }
  await expect(field).toBeVisible();
  return field;
}

/** The open block style cards, as a dialog named for the row. */
export function blockStyleCards(page: Page): Locator {
  return page.getByRole("dialog", { name: "Applied style" });
}

/**
 * The block style tiles, opening the cards from "Change" where they are
 * closed: a click on a tile closes them, as the row then names the choice.
 * Exact: a control whose value comes from a block style names its group after
 * that source ("Text align Comes from Hero block style").
 */
export async function blockStyleTiles(page: Page): Promise<Locator> {
  const cards = blockStyleCards(page);
  if (!(await cards.isVisible())) {
    await inspector(page)
      .getByRole("button", { name: /^Change applied style: / })
      .click();
  }
  const tiles = cards.getByRole("radiogroup", {
    name: "Block style",
    exact: true,
  });
  await expect(tiles).toBeVisible();
  return tiles;
}

/** The Style tab's "Applied style" row. */
export function appliedStyleRow(page: Page): Locator {
  return inspector(page).locator("[data-applied-style]");
}
