/**
 * A heading broken onto a new line with Shift+Enter, in the real editor:
 * on the canvas, where Enter still finishes the edit, and in the panel's
 * Text box. The break is drawn as a line break. A heading saved as one
 * string keeps its newline as that break; once edited, the heading's words
 * are stored as one paragraph with a line break in it, as a Text's are.
 *
 * Each test makes its own page, so no lock is needed.
 *
 * @module tests/builder-heading-line-break.spec
 */
import { expect, type Page } from "@playwright/test";

import { pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { storedWords } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const HEADING = "00000000-0000-4000-8000-00000000c349";

/** A page holding one Heading with `text`: its id and slug. */
async function savePage(
  page: Page,
  text: string,
  status: "draft" | "published"
): Promise<{ id: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `heading-line-break-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Heading line break ${stamp}`,
      slug,
      status,
      noHeaderFooter: true,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: HEADING,
            type: "core/heading",
            version: 1,
            props: { text, level: "h2" },
          },
        ],
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

/** A draft page holding one Heading, "YOUR WORKING", and its id. */
async function createPage(page: Page): Promise<string> {
  return (await savePage(page, "YOUR WORKING", "draft")).id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

/** The heading's text as the saved draft stores it. */
async function storedText(page: Page, id: string): Promise<unknown> {
  const read = await page.request.get(`${ENTRIES}/${id}?status=all`);
  expect(read.ok(), `reading the page: ${read.status()}`).toBe(true);
  const body = (await read.json()) as { item?: { content: unknown } };
  const item = (body.item ?? body) as { content: unknown };
  const content =
    typeof item.content === "string" ? JSON.parse(item.content) : item.content;
  return (content as { nodes: { props: { text?: unknown } }[] }).nodes[0]?.props
    .text;
}

/** The heading's stored words, a line each. */
async function storedLines(page: Page, id: string): Promise<string> {
  return storedWords(await storedText(page, id));
}

const BROKEN = "YOUR WORKING\nPARTNER.";

test.describe("a heading broken with Shift+Enter", () => {
  test.describe.configure({ timeout: 180_000 });

  test("on the canvas: Shift+Enter breaks the line, Enter finishes", async ({
    page,
  }) => {
    const id = await createPage(page);
    await openBuilder(page, id);
    const heading = canvasBlock(page, HEADING);
    await heading.click();
    await expect(
      page.getByRole("toolbar", { name: "Block actions" })
    ).toBeVisible();
    // Selected, with the canvas holding the keys, Enter starts typing in it,
    // in the same editor a Text's words take bold, italic and links in.
    await page.keyboard.press("Enter");
    await expect(heading).toHaveAttribute("contenteditable", "true");
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Enter");
    // Still typing: Shift+Enter is the break, not the end of the edit.
    await expect(heading).toHaveAttribute("contenteditable", "true");
    await page.keyboard.type("PARTNER.");
    await page.keyboard.press("Enter");
    await expect(heading).not.toHaveAttribute("contenteditable");
    // Drawn as a line break, the words on two lines, and nothing else.
    await expect
      .poll(() => heading.evaluate(node => node.innerHTML))
      .toBe("YOUR WORKING<br>PARTNER.");
    await pressSave(page);
    await expect
      .poll(() => storedLines(page, id), { timeout: 30_000 })
      .toBe(BROKEN);
  });

  test("in the panel: the Text box keeps a Shift+Enter break", async ({
    page,
  }) => {
    const id = await createPage(page);
    await openBuilder(page, id);
    await canvasBlock(page, HEADING).click();
    const box = page
      .getByTestId("inspector")
      .getByRole("textbox", { name: "Text", exact: true });
    await expect(box).toBeVisible();
    await box.click();
    // The field's editor arrives on focus: the keys go to it once it has.
    await expect(box).toHaveAttribute("contenteditable", "true");
    await box.press("End");
    await box.press("Shift+Enter");
    await box.pressSequentially("PARTNER.");
    await expect(box.locator("br")).toHaveCount(1);
    // Enter ends the edit, and adds no line.
    await box.press("Enter");
    await expect(box).not.toBeFocused();
    // Finished, the field goes back to its plain preview, which reads the
    // break as a space, as it does for a Text's passage: the canvas and the
    // stored value below are where the break must still be.
    await expect(box).not.toHaveAttribute("contenteditable", "true");
    await expect(box).toHaveText("YOUR WORKING PARTNER.");
    await expect
      .poll(() => canvasBlock(page, HEADING).evaluate(node => node.innerHTML))
      .toBe("YOUR WORKING<br>PARTNER.");
    await pressSave(page);
    await expect
      .poll(() => storedLines(page, id), { timeout: 30_000 })
      .toBe(BROKEN);
  });

  test("on the live page: the break is in the same place at every width", async ({
    page,
  }) => {
    const { slug } = await savePage(page, BROKEN, "published");
    // Desktop, tablet and phone widths: the break is the author's, not the
    // screen's, so "PARTNER." starts its own line at each.
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/${slug}`);
      const heading = page.getByRole("heading", { level: 2 });
      await expect(heading).toHaveText(/YOUR WORKING\s*PARTNER\./);
      const lines = await heading.evaluate(node => {
        // Each text node's first line box: the words before the break and
        // the words after it.
        const tops = [...node.querySelectorAll("*"), node]
          .flatMap(element => [...element.childNodes])
          .filter(child => child.nodeType === Node.TEXT_NODE)
          .map(child => {
            const range = document.createRange();
            range.selectNodeContents(child);
            return {
              words: child.textContent ?? "",
              top: range.getClientRects()[0]?.top ?? 0,
            };
          });
        return { html: node.innerHTML, tops };
      });
      expect(lines.html, `at ${width}px`).toContain("YOUR WORKING<br>PARTNER.");
      const [before, after] = lines.tops;
      expect(before?.words).toBe("YOUR WORKING");
      expect(after?.words).toBe("PARTNER.");
      expect(after?.top ?? 0, `at ${width}px`).toBeGreaterThan(
        before?.top ?? 0
      );
    }
  });
});
