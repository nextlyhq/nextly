/**
 * A new page is ready to type, in a browser: from the Pages list's New page
 * dialog to typed text, with nothing but the title asked and one press on
 * the canvas.
 *
 * What it asserts, and the broken version each rules out:
 *
 * - "Start typing" is on the empty page beside "＋ Add a block", and Add is
 *   not opened beside it; a page that opened on Add alone fails.
 * - Pressed, the page holds the title as its Heading 1 and a Rich text block
 *   under it, in a Section, the button gone with the page's emptiness.
 * - The caret is in the text block, so typed words land there without a
 *   click: a page whose text block was added but not opened for typing (the
 *   keys going to the page, or to the heading) fails, because the words are
 *   read back from the saved text block.
 * - While the words are typed, the text buttons' bar is clear of the
 *   heading above them; a bar drawn over it fails.
 * - Saved, the page stores exactly those two blocks in one Section, the
 *   heading's words the title and the text block's the sentences typed.
 *
 * @module tests/builder-new-page-start-typing.spec
 */
import { expect, type Page } from "@playwright/test";

import { canvasRoot, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

const TITLE = "Privacy policy";

const TYPED =
  "We keep your name and email to answer you. We never sell your details.";

/** The plain words of a stored rich-text value, its paragraphs run on. */
function wordsOf(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const node = value as { text?: unknown; children?: unknown; root?: unknown };
  if (typeof node.text === "string") return node.text;
  if (node.root !== undefined) return wordsOf(node.root);
  return Array.isArray(node.children)
    ? node.children.map(child => wordsOf(child)).join("")
    : "";
}

/** Make a page from the Pages list's New page dialog; its id. */
async function newPage(page: Page, title: string): Promise<string> {
  await gotoAdmin(page, "/collections/pages");
  await page.getByRole("button", { name: /^New / }).click();
  const dialog = page.getByRole("dialog", { name: "New page" });
  await dialog.getByRole("textbox", { name: "Title" }).fill(title);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await expect(page).toHaveURL(
    /\/collections\/pages\/[^/]+\/builder\?field=content$/,
    { timeout: 60_000 }
  );
  const id = /\/collections\/pages\/([^/]+)\/builder/.exec(page.url())?.[1];
  if (id === undefined) throw new Error("[e2e] no page id in the address");
  return decodeURIComponent(id);
}

test.describe("a new page is ready to type", () => {
  test.describe.configure({ timeout: 240_000 });

  test("from New page to typed text: the title as the heading, the words in the text block", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await newPage(page, TITLE);

    const area = page.locator(".nx-page-start");
    const start = area.getByRole("button", { name: "Start typing" });
    await expect(start).toBeVisible({ timeout: 60_000 });
    await expect(
      area.getByRole("button", { name: "Add a block" })
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "Editor panels" })
        .getByRole("button", { name: "Add", exact: true })
    ).toHaveAttribute("aria-pressed", "false");
    // The canvas is mounted into its frame after the start area is drawn.
    await expect(await canvasRoot(page)).toBeAttached({ timeout: 60_000 });

    await start.click();
    await expect(area).toHaveCount(0);

    // The title as the page's Heading 1, and the text block opened for
    // typing: its editor is what has focus in the frame.
    const frame = canvasFrame(page);
    await expect(
      frame.locator(".nx-canvas h1", { hasText: TITLE })
    ).toBeVisible();
    const passage = frame.locator(
      '[data-nx-prop="content"][contenteditable="true"]'
    );
    await expect(passage).toBeVisible({ timeout: 30_000 });
    await expect(passage).toBeFocused();

    await page.keyboard.type(TYPED);
    await expect(passage).toHaveText(TYPED);

    // While the words are typed, the one bar holds the text buttons and
    // leaves the heading just written above them in view: a bar drawn above
    // the text, over the heading, fails.
    const bar = page.getByRole("toolbar", { name: "Text formatting" });
    await expect(bar).toBeVisible();
    const heading = frame.locator(".nx-canvas h1", { hasText: TITLE });
    await expect
      .poll(async () => {
        const [over, under] = await Promise.all([
          bar.boundingBox(),
          heading.boundingBox(),
        ]);
        if (over === null || under === null) return "unmeasured";
        const apart =
          over.y >= under.y + under.height ||
          over.y + over.height <= under.y ||
          over.x >= under.x + under.width ||
          over.x + over.width <= under.x;
        return apart ? "clear" : "over the heading";
      })
      .toBe("clear");

    const saved = page.waitForResponse(
      response =>
        response.url().includes("/collections/pages/entries") &&
        ["PATCH", "PUT", "POST"].includes(response.request().method()) &&
        response.ok()
    );
    await pressSave(page);
    await saved;

    await expect
      .poll(async () => {
        const nodes = await storedPageNodes(page.request, ENTRIES, id);
        return nodes.map(node => {
          const slots = (node.slots ?? {}) as Record<string, unknown>;
          const inside = (slots.children ?? []) as Record<string, unknown>[];
          return {
            type: node.type,
            inside: inside.map(child => {
              const props = (child.props ?? {}) as Record<string, unknown>;
              return child.type === "core/rich-text"
                ? { type: child.type, words: wordsOf(props.content) }
                : { type: child.type, text: props.text, level: props.level };
            }),
          };
        });
      })
      .toEqual([
        {
          type: "core/section",
          inside: [
            { type: "core/heading", text: TITLE, level: "h1" },
            { type: "core/rich-text", words: TYPED },
          ],
        },
      ]);
  });
});
