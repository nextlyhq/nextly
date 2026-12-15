/**
 * A page written right to left, edited in an English admin: the canvas
 * previews it right to left, and its title keeps its own direction beside
 * English titles in the Pages panel and the title's page switcher.
 *
 * The playground's pages are not translated and its default language is
 * English, so no language of the page's own names a direction: the canvas
 * reads it from the page's own words, never from the admin's language.
 *
 * @module tests/builder-right-to-left.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasBlock } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

/** "About us", in Urdu. */
const URDU = "ہمارے بارے میں";

async function createPage(
  page: Page,
  title: string,
  text: string
): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title,
      slug: `rtl-${stamp}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "lead",
            type: "core/heading",
            version: 1,
            props: { text, level: "h2" },
          },
        ],
      },
    },
  });
  expect(created.ok(), `creating a page: ${created.status()}`).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** The direction an element is laid out in. */
function directionOf(locator: Locator): Promise<string> {
  return locator.evaluate(element => getComputedStyle(element).direction);
}

test.describe("a right-to-left page in an English admin", () => {
  test.describe.configure({ timeout: 180_000 });

  test("previews right to left, and its title keeps its own direction in the lists", async ({
    page,
  }) => {
    const stamp = String(Date.now());
    const english = `About ${stamp}`;
    const urdu = `${URDU} ${stamp}`;
    await createPage(page, english, "About us");
    const id = await createPage(page, urdu, "ہم کون ہیں");

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(canvasBlock(page, "lead")).toBeVisible({ timeout: 60_000 });

    // The admin is English, left to right.
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).direction
      )
    ).toBe("ltr");
    // The canvas previews the Urdu page right to left.
    expect(await directionOf(canvasBlock(page, "lead"))).toBe("rtl");

    // The title's switcher: the Urdu title in its own direction.
    const trigger = page.getByRole("button", { name: `${urdu}: switch page` });
    await expect(trigger).toBeVisible();
    expect(await directionOf(trigger.locator("[dir]").first())).toBe("rtl");

    // The Pages panel: the Urdu title right to left, the English one left to
    // right, in one left-to-right list.
    const item = page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Pages" });
    if ((await item.getAttribute("aria-pressed")) !== "true")
      await item.click();
    const panel = page.getByRole("region", { name: "Pages" }).first();
    await panel.getByRole("textbox", { name: "Search pages" }).fill(stamp);
    const urduRow = panel.getByRole("button", { name: urdu, exact: true });
    const englishRow = panel.getByRole("button", {
      name: english,
      exact: true,
    });
    await expect(urduRow).toBeVisible();
    await expect(englishRow).toBeVisible();
    expect(await directionOf(urduRow)).toBe("rtl");
    expect(await directionOf(englishRow)).toBe("ltr");
    expect(await directionOf(panel)).toBe("ltr");
  });
});
