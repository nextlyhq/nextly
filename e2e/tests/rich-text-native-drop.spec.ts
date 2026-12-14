/**
 * Text dragged into an entry's rich-text field from outside the editor is
 * inserted where it is dropped.
 *
 * Only a real browser can answer this. Text whose drag did not start in a
 * Lexical editor is inserted by the browser's own editable drop (a
 * `beforeinput` of type `insertFromDrop`), which the browser runs only when
 * the page left the drag's `dragover` uncancelled. A synthetic event never
 * runs a browser's default action, so a unit test can show the `dragover` is
 * left alone (`RichTextInput.test.tsx`) but not that the words arrive.
 * Playwright's mouse composes a real drag through Chromium's drag controller.
 */
import { expect } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

test("text dragged in from outside the editor is inserted where it is dropped", async ({
  page,
}) => {
  // `/create`, from `routes.ts`, not `/new`: the router remaps it. A new post
  // starts in the standard editor, so its Content field is the rich-text one.
  await gotoAdmin(page, "/collections/posts/create");
  const editor = page
    .locator("main")
    .getByRole("textbox", { name: /^content$/i });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await editor.click();
  await page.keyboard.type("Typed first.");
  await expect(editor).toContainText("Typed first.");

  // A drag source outside every editor, as text dragged from another part of
  // the page or another application arrives: it carries plain text and
  // nothing Lexical put there.
  await page.evaluate(() => {
    const source = document.createElement("div");
    source.textContent = "Drag me";
    source.draggable = true;
    source.setAttribute("role", "button");
    source.setAttribute("aria-label", "External drag source");
    source.style.cssText =
      "position:fixed;bottom:8px;right:8px;z-index:2147483647;padding:12px;";
    source.addEventListener("dragstart", event => {
      event.dataTransfer?.setData("text/plain", " Dropped from outside.");
    });
    document.body.appendChild(source);
  });
  const from = await page
    .getByRole("button", { name: "External drag source" })
    .boundingBox();
  const to = await editor.boundingBox();
  if (from === null || to === null) throw new Error("nothing to drag between");

  // Pressed on the source, moved off it far enough to start a drag, then
  // carried in steps to the editor and released over the typed line.
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x - 40, from.y - 40, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
    steps: 15,
  });
  await page.mouse.up();

  await expect(editor).toContainText("Dropped from outside.");
  // The drop added to the document rather than replacing it.
  await expect(editor).toContainText("Typed first.");
});
