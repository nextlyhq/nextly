/**
 * One long unbroken word in a Form, on the page and in the builder's panel.
 *
 * - On a published page at a phone's 390 px, a button and a label holding
 *   one 80-letter word each wrap inside the form: nothing runs past it, and
 *   the page does not scroll sideways.
 * - In the right panel, a field whose label is one 300-letter word keeps its
 *   row within the panel, the label cut with "…", its handle and Remove
 *   where a short row has them, and the rows are reached
 *   by Tab, their handles moving fields with the arrow keys.
 *
 * @module tests/builder-form-long-words.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { openPanelSection } from "./support/builder-chrome";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

const BUTTON_WORD = "W".repeat(80);
const LABEL_WORD = "L".repeat(80);
const PANEL_WORD = "P".repeat(300);

async function seed(
  page: Page,
  fields: readonly Record<string, unknown>[],
  status: "draft" | "published"
): Promise<{ id: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `long-words-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Long words ${stamp}`,
      slug,
      status,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "form",
            type: "core/form",
            version: 3,
            props: { submitText: BUTTON_WORD, fields },
          },
        ],
      },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  return { id, slug };
}

/** An element's box, as the page lays it out. */
function boxOf(locator: Locator) {
  return locator.evaluate(element => {
    const box = element.getBoundingClientRect();
    return { left: box.left, right: box.right, height: box.height };
  });
}

test.describe("one long unbroken word in a Form", () => {
  test.describe.configure({ timeout: 180_000 });

  test("wraps inside the form's button and label on a phone", async ({
    page,
  }) => {
    const { slug } = await seed(
      page,
      [{ label: LABEL_WORD, name: "long", type: "text" }],
      "published"
    );
    await page.setViewportSize({ width: 390, height: 844 });
    const response = await page.goto(`/${slug}`);
    expect(response?.status()).toBe(200);

    const form = page
      .locator("form")
      .filter({ has: page.locator("button[type=submit]") })
      .first();
    const button = form.locator("button[type=submit]");
    const label = form.locator("label", { hasText: LABEL_WORD });
    await expect(button).toBeVisible();
    await expect(label).toBeVisible();

    const within = await boxOf(form);
    for (const part of [button, label]) {
      const box = await boxOf(part);
      expect(box.left).toBeGreaterThanOrEqual(within.left - 0.5);
      expect(box.right).toBeLessThanOrEqual(within.right + 0.5);
      // Its words wrap rather than run on: what it holds fits its box.
      expect(
        await part.evaluate(
          element => element.scrollWidth <= element.clientWidth + 1
        )
      ).toBe(true);
    }
    // Wrapped onto more than one line, so the word did break.
    const line = await button.evaluate(
      element => parseFloat(getComputedStyle(element).lineHeight) || 0
    );
    expect((await boxOf(button)).height).toBeGreaterThan(line * 1.5);
    // And the page does not scroll sideways.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
  });

  test("keeps a long label's row within the right panel, reached by keyboard", async ({
    page,
  }) => {
    const { id } = await seed(
      page,
      [
        { label: PANEL_WORD, name: "long", type: "text" },
        { label: "Email", name: "email", type: "email" },
      ],
      "draft"
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(canvasBlock(page, "form")).toBeVisible({ timeout: 60_000 });
    await canvasBlock(page, "form").click();
    await page.getByRole("tab", { name: "Content" }).click();
    const content = page.getByRole("tabpanel", { name: "Content" });
    await openPanelSection(page, "Content", "Fields");
    const list = content.getByRole("list", { name: "Fields" });
    await expect(list).toBeVisible();

    const panel = await boxOf(content);
    const rows = list.getByRole("listitem");
    for (const row of await rows.all()) {
      const box = await boxOf(row);
      expect(box.right).toBeLessThanOrEqual(panel.right + 0.5);
    }
    // The long label is cut with "…" inside its row, whole on hover.
    const words = rows.first().locator(".nx-form-fields__label");
    await expect(words).toHaveAttribute("title", PANEL_WORD);
    expect(
      await words.evaluate(element => element.scrollWidth > element.clientWidth)
    ).toBe(true);
    expect(
      await words.evaluate(element => getComputedStyle(element).textOverflow)
    ).toBe("ellipsis");
    // Its handle and Remove sit exactly where the short row's do: the label
    // gives way, never the row's controls.
    for (const control of [/^Move /, /^Remove /]) {
      const long = await boxOf(
        rows.first().getByRole("button", { name: control })
      );
      const short = await boxOf(
        rows.nth(1).getByRole("button", { name: control })
      );
      expect(Math.abs(long.left - short.left)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(long.right - short.right)).toBeLessThanOrEqual(0.5);
    }

    // Reached by Tab: from the first row's handle to its title, then on.
    const handle = rows.first().getByRole("button", { name: /^Move / });
    await handle.focus();
    await page.keyboard.press("Tab");
    await expect(
      rows.first().getByRole("button", { name: new RegExp(`^${PANEL_WORD}`) })
    ).toBeFocused();
    // And the handle moves the field with the arrow keys.
    await handle.focus();
    await page.keyboard.press("ArrowDown");
    await expect(rows.first()).toContainText("Email");
  });
});
