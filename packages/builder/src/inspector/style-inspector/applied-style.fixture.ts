/**
 * For tests: the block style cards, opened as an author opens them, from the
 * Style tab's "Applied style: <name> · Change" row. A click on a tile closes
 * the cards, as the row then names the choice, so each reading here opens
 * them again where they are closed.
 *
 * Read from the document rather than through Testing Library, which only
 * test files may import (`layering.test.ts`); the tests that use these hold
 * the row's names themselves.
 *
 * @module applied-style.fixture
 */
import { act } from "react";

import { oneOf } from "../find-a-setting.fixture";

/** The row's "Change". */
export function changeAppliedStyle(): HTMLButtonElement {
  return oneOf<HTMLButtonElement>(".nx-applied-style__change");
}

/** The open cards, opened from "Change" where they are closed. */
export function blockStyleCards(): HTMLElement {
  const open = document.querySelector<HTMLElement>(".nx-applied-style__cards");
  if (open !== null) return open;
  act(() => changeAppliedStyle().click());
  return oneOf<HTMLElement>(".nx-applied-style__cards");
}

/** The tiles, in the open cards. */
export function blockStyleTiles(): HTMLElement {
  const tiles = blockStyleCards().querySelector<HTMLElement>(
    '[role="radiogroup"]'
  );
  if (tiles === null) throw new Error("the cards draw no tiles");
  return tiles;
}
