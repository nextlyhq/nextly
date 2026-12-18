/**
 * A page's Details in a browser, at 1280 × 720, opened from the right panel
 * in place of the canvas, with no dialog: the form's own row of tabs, the
 * page's title and a field a site adds to Pages (the fixture's Summary)
 * among its fields, the page's Code tab last for someone who manages the
 * site, no axe violation, no sideways scrolling; and a Publish refused for a
 * field there offering "Show me", which opens Details with the field
 * focused.
 *
 * @module tests/builder-page-settings-tabs.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import {
  openPageSettings,
  pageDetails,
  showPage,
} from "./support/settings-doors";
import { test } from "./support/test";

const API = "/admin/api";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** What the fixture's Summary rule says when a save refuses it. */
const SUMMARY_RULE = "A summary can't hold < or >.";

/** A page of its own, so no other spec meets its title or address. */
async function seedPage(page: Page, name: string): Promise<string> {
  await gotoAdmin(page, "/");
  const made = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `${name} ${STAMP}`,
      slug: `${name.toLowerCase().replaceAll(" ", "-")}-${STAMP}`,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "lead",
            type: "core/heading",
            version: 1,
            props: { text: "Our plans", level: "h2" },
          },
        ],
      },
    },
  });
  expect(made.ok(), `creating the page: ${made.status()}`).toBe(true);
  return ((await made.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 30_000,
  });
}

test.describe("A page's Details", () => {
  test("is the form's own row of tabs with the page's fields, Code last, and no dialog", async ({
    page,
  }) => {
    const id = await seedPage(page, "Tab row");
    await openBuilder(page, id);
    const details = await openPageSettings(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // One row: the form's own fields first, the page's Code last.
    await expect(details.getByRole("tablist")).toHaveCount(1);
    const names = await details.getByRole("tab").allTextContents();
    expect(names[0]).toBe("Content");
    expect(names.at(-1)).toBe("Code");
    expect(names).not.toContain("More details");

    // The page's title, and the fixture's Summary, which the builder knows
    // nothing of.
    await expect(
      details.getByRole("textbox", { name: "Title", exact: true })
    ).toHaveValue(`Tab row ${STAMP}`);
    await expect(
      details.getByRole("textbox", { name: "Summary" })
    ).toBeVisible();
    await expectNoAxeViolations(page);

    // No sideways scrolling at this size.
    const sideways = await details.evaluate(
      element => element.scrollWidth > element.clientWidth
    );
    expect(sideways, "Details scrolls sideways at 1280 × 720").toBe(false);
  });

  test("offers Show me for a field a Publish refused, opening Details with it focused", async ({
    page,
  }) => {
    const id = await seedPage(page, "Show me");
    await openBuilder(page, id);
    const details = await openPageSettings(page);
    await details.getByRole("textbox", { name: "Summary" }).fill("<b>Big</b>");
    await showPage(page);

    await page
      .locator('[data-topbar="end"]')
      .getByRole("button", { name: "Publish", exact: true })
      .click();
    const showMe = page.getByRole("button", { name: "Show me Summary" });
    await expect(showMe).toBeVisible();
    await expect(page.getByText(SUMMARY_RULE).first()).toBeVisible();
    await showMe.click();

    await expect(pageDetails(page)).toBeVisible();
    await expect(
      pageDetails(page).getByRole("textbox", { name: "Summary" })
    ).toBeFocused();
  });
});
