/**
 * For tests: the block panel's "Find a setting" field, opened as an author
 * opens it. The field sits in a search row that the ⌕ button beside the
 * block's name opens, so a test that types a search opens the row first.
 *
 * @module find-a-setting.fixture
 */
import { fireEvent, screen } from "@testing-library/react";

/** The "Find a setting" field, opening its row where it is closed. */
export function findSettingField(): HTMLInputElement {
  const open = screen.queryByRole("searchbox", { name: "Find a setting" });
  if (open instanceof HTMLInputElement) return open;
  fireEvent.click(screen.getByRole("button", { name: "Find a setting" }));
  const field = screen.getByRole("searchbox", { name: "Find a setting" });
  if (!(field instanceof HTMLInputElement)) {
    throw new Error("Find a setting is not a text field");
  }
  return field;
}

/** "Set here", beside the field, opening the row where it is closed. */
export function setHereButton(): HTMLElement {
  findSettingField();
  return screen.getByRole("button", { name: "Set here" });
}
