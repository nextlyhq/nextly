/**
 * A past version in the entry editor draws the place tabs again, each with
 * its own count of what the comparison says changed.
 *
 * The document is a post, because the contributions fixture registers a tab
 * at the post edit page's place: a tab that edits no field of the document,
 * so it carries no count, while the content tab carries what changed outside
 * the tabs' fields — here, the title the second save changed.
 *
 * The document and its second version are written through the API, so what
 * the test watches is history, not the editor's create flow.
 *
 * @module e2e/tests/history-version-place-tabs.spec
 */
import { expect, type Page } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";

const ENTRIES = "/admin/api/collections/posts/entries";

/** A post saved twice: the title changes between the two versions. */
async function postWithTwoVersions(page: Page): Promise<string> {
  const stamp = Date.now();
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Place tabs ${stamp}`,
      slug: `place-tabs-${stamp}`,
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };
  const updated = await page.request.patch(`${ENTRIES}/${item.id}`, {
    data: { title: `Place tabs, retitled ${stamp}`, _overwrite: true },
  });
  expect(updated.ok(), await updated.text()).toBe(true);
  return item.id;
}

/** Open History and choose the newest version, the one with changes. */
async function showNewestVersion(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/posts/${id}?history=1`);
  const rows = page.getByRole("button", { name: /Version \d+/ });
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await rows.first().click();
  await expect(page.getByRole("region", { name: "Comparison" })).toBeVisible({
    timeout: 30_000,
  });
}

test.describe("place tabs on a past version in the editor", () => {
  test("the strip draws with each tab's count against the comparison", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await postWithTwoVersions(page);
    await showNewestVersion(page, id);

    // The strip: the page's content first, then the fixture tab delivered to
    // the post's edit place — shown again on a past version, where today it
    // is withheld.
    const strip = page.getByRole("tablist");
    await expect(strip).toBeVisible();
    const content = strip.getByRole("tab", { name: /^Content/ });
    const fixture = strip.getByRole("tab", { name: /^Fixture/ });
    await expect(content).toBeVisible();
    await expect(fixture).toBeVisible();
    // In the strip's own order: the content tab first, the fixture after it.
    const labels = await strip.getByRole("tab").allInnerTexts();
    const order = labels.map(label => label.trim().split(/\s/)[0]);
    expect(order.indexOf("Content")).toBe(0);
    expect(order.indexOf("Fixture")).toBeGreaterThan(0);

    // The title the second save changed belongs to no tab's fields, so the
    // content tab carries it: one change, said in words in the tab's name.
    await expect(content).toHaveAccessibleName(
      /Content 1, 1 of \d+ fields? changed/
    );

    // The pill itself is drawn, so the absence below is read where pills
    // do show.
    const contentPill = content.locator("[data-tab-badge]");
    await expect(contentPill).toBeVisible();
    await expect(contentPill).toContainText("1");

    // The fixture tab edits no field of the document, so it carries no
    // count: none is invented for it.
    await expect(fixture.locator("[data-tab-badge]")).toHaveCount(0);

    await expectNoAxeViolations(page, { include: "main" });

    // Back to current: the strip stays, on the live document.
    await page
      .getByRole("banner")
      .getByRole("button", { name: "Back to current" })
      .click();
    await expect(page.getByRole("region", { name: "Comparison" })).toHaveCount(
      0
    );
    await expect(strip).toBeVisible();
    await expect(fixture).toBeVisible();
  });
});
