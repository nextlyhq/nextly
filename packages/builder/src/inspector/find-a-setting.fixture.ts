/**
 * For tests: the block panel's "Find a setting" field, opened as an author
 * opens it. The field sits in a search row that the ⌕ button beside the
 * block's name opens, so a test that types a search opens the row first.
 *
 * Read from the document by the glossary's words rather than through Testing
 * Library, which only test files may import (`layering.test.ts`).
 *
 * @module find-a-setting.fixture
 */
import { act } from "react";

import { PANEL_TOP_WORDS } from "../glossary/editor-words";

const FIELD = `input[type="search"][aria-label="${PANEL_TOP_WORDS.findSetting}"]`;
const OPENER = `button[aria-label="${PANEL_TOP_WORDS.findSetting}"]`;

/** The one element `selector` finds in the document, which must be there. */
export function oneOf<T extends Element>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (found === null) throw new Error(`nothing matches ${selector}`);
  return found;
}

/** The "Find a setting" field, opening its row where it is closed. */
export function findSettingField(): HTMLInputElement {
  const open = document.querySelector<HTMLInputElement>(FIELD);
  if (open !== null) return open;
  act(() => oneOf<HTMLButtonElement>(OPENER).click());
  return oneOf<HTMLInputElement>(FIELD);
}

/** "Set here", beside the field, opening the row where it is closed. */
export function setHereButton(): HTMLButtonElement {
  findSettingField();
  return oneOf<HTMLButtonElement>(".nx-settings-search__toggle");
}
