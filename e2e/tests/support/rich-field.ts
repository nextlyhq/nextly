/**
 * Typing into a block panel's rich text field: a Text's or a Heading's
 * words, which take bold, italic and links.
 *
 * The field becomes editable once its editor arrives, on focus, so a plain
 * `fill` finds no editable element to write to. The field is clicked, waited
 * for, its words selected, and the new ones typed, as an author would.
 *
 * @module tests/support/rich-field
 */
import { expect, type Locator } from "@playwright/test";

/** Replace the words in the rich text field `field` with `words`. */
export async function replaceWords(
  field: Locator,
  words: string
): Promise<void> {
  await field.click();
  await expect(field).toHaveAttribute("contenteditable", "true");
  await field.press("ControlOrMeta+a");
  await field.pressSequentially(words);
}
