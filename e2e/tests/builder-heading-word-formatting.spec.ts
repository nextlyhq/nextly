/**
 * Words in a heading made bold, italic and a link with the text toolbar, in
 * the real editor: the same toolbar a Text's words take them from, on the
 * canvas, and the heading published as ONE heading at its level with the
 * formatting inside it.
 *
 * Each test makes its own pages, so no lock is needed. Black box like the
 * rest of `e2e/`: no product code is imported.
 *
 * @module tests/builder-heading-word-formatting.spec
 */
import { expect, type Page } from "@playwright/test";

import { pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const HEADING = "00000000-0000-4000-8000-00000000c41a";
const ADDRESS = "https://example.com/growth";

/** A page holding one h2 Heading with `text`: its id and slug. */
async function savePage(
  page: Page,
  text: unknown,
  status: "draft" | "published"
): Promise<{ id: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `heading-word-formatting-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Heading word formatting ${stamp}`,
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

/**
 * Select `count` characters that end `skip` characters before the line's
 * end: the last `count` characters when `skip` is 0.
 */
async function selectLast(page: Page, count: number, skip = 0): Promise<void> {
  await page.keyboard.press("End");
  for (let i = 0; i < skip; i++) await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < count; i++) await page.keyboard.press("Shift+ArrowLeft");
}

test.describe("words in a heading", () => {
  test.describe.configure({ timeout: 180_000 });

  test("take bold, italic and a link from the text toolbar, and publish inside one heading", async ({
    page,
  }) => {
    const { id } = await savePage(page, "Ready for Business Growth", "draft");
    await openBuilder(page, id);
    const heading = canvasBlock(page, HEADING);
    await heading.click();
    await expect(
      page.getByRole("toolbar", { name: "Block actions" })
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(heading).toHaveAttribute("contenteditable", "true");

    // The same toolbar a Text's words have: B, I and Link.
    await selectLast(page, "Business Growth".length);
    const bar = page.getByRole("toolbar", { name: "Text formatting" });
    await expect(bar).toBeVisible();
    for (const name of ["Bold", "Italic", "Link"]) {
      await expect(bar.getByRole("button", { name })).toBeVisible();
    }

    // Bold on one word and italic on the next, from the bar's keys and its
    // buttons, as a Text's words take them.
    await selectLast(page, "Business".length, " Growth".length);
    await page.keyboard.press("ControlOrMeta+b");
    await expect(heading.locator("strong")).toHaveText("Business");

    await selectLast(page, "Growth".length);
    await bar.getByRole("button", { name: "Italic" }).click();
    await expect(heading.locator("em")).toHaveText("Growth");

    await selectLast(page, "Business Growth".length);
    await page.keyboard.press("ControlOrMeta+k");
    const address = page.getByRole("textbox", { name: "Link address" });
    await expect(address).toBeFocused();
    await address.fill(ADDRESS);
    await address.press("Enter");
    await expect(heading.locator("a")).toHaveAttribute("href", ADDRESS);

    // Enter finishes the heading's edit, as it always has.
    await heading.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect(heading).not.toHaveAttribute("contenteditable");
    // Still one heading's words: the formatting is inside it.
    await expect(heading).toHaveText("Ready for Business Growth");

    await pressSave(page);
    await expect
      .poll(async () => JSON.stringify(await storedText(page, id)), {
        timeout: 30_000,
      })
      .toContain(ADDRESS);
    const stored = await storedText(page, id);

    // Published as it was saved: one h2, the bold, italic and link inside it.
    const { slug } = await savePage(page, stored, "published");
    await page.goto(`/${slug}`);
    const published = page.getByRole("heading", { level: 2 });
    await expect(published).toHaveCount(1);
    await expect(published).toHaveText("Ready for Business Growth");
    await expect(published.locator("a")).toHaveAttribute("href", ADDRESS);
    await expect(published.locator("strong")).toHaveText("Business");
    await expect(published.locator("em")).toHaveText("Growth");
  });

  test("saved before formatting, still published as its plain words", async ({
    page,
  }) => {
    const { slug } = await savePage(
      page,
      "Ready for Business Growth",
      "published"
    );
    await page.goto(`/${slug}`);
    const published = page.getByRole("heading", { level: 2 });
    await expect(published).toHaveCount(1);
    expect(await published.innerHTML()).toBe("Ready for Business Growth");
  });
});
