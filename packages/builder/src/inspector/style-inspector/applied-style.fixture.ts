/**
 * For tests: the block style cards, opened as an author opens them, from the
 * Style tab's "Applied style: <name> · Change" row. A click on a tile closes
 * the cards, as the row then names the choice, so each reading here opens
 * them again where they are closed.
 *
 * @module applied-style.fixture
 */
import { fireEvent, screen, within } from "@testing-library/react";

/** The row's "Change", named with the row's label. */
export function changeAppliedStyle(): HTMLElement {
  return screen.getByRole("button", { name: "Change Applied style" });
}

/** The open cards, opened from "Change" where they are closed. */
export function blockStyleCards(): HTMLElement {
  const open = screen.queryByRole("dialog", { name: "Applied style" });
  if (open !== null) return open;
  fireEvent.click(changeAppliedStyle());
  return screen.getByRole("dialog", { name: "Applied style" });
}

/** The tiles, in the open cards. */
export function blockStyleTiles(): HTMLElement {
  return within(blockStyleCards()).getByRole("radiogroup", {
    name: "Block style",
  });
}
