/**
 * A translated document a workflow holds, in a real browser: the Languages menu in the editor's
 * header says each language's stage beside its status, and the open menu is held to WCAG 2.2 AA
 * in light and dark. The playground's `reviewed-pages` collection has a workflow of its own, so
 * this spec shares nothing with the notes' review workflow and holds no lock.
 */
import { expect } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/reviewed-pages/entries";

for (const theme of ["light", "dark"] as const satisfies readonly Theme[]) {
  test(`the Languages menu says the stage each language stands in (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const stamp = Date.now().toString(36);
    // Written in English alone: English stands in Drafting, and no other language has any of
    // its own to review yet.
    const created = await page.request.post(PAGES, {
      data: {
        title: `Workflow page ${stamp}`,
        summary: `What changes for readers, ${stamp}.`,
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { item } = (await created.json()) as { item: { id: string } };

    await gotoAdmin(page, `/collections/reviewed-pages/${item.id}`, theme);
    // The languages are a menu of the header's Languages button, where the
    // side panel's list of them was.
    await page
      .getByRole("button", { name: /^Languages/ })
      .click({ timeout: 30_000 });
    const languages = page.getByRole("group", { name: "Languages" });
    await expect(languages).toBeVisible();
    const english = languages
      .getByRole("menuitem")
      .filter({ hasText: "English" });
    await expect(english.locator("[data-review-stage]")).toHaveText(/Drafting/);
    // Words with the shape of the stage's kind, so it never rests on colour.
    await expect(
      english.locator('[data-review-stage] [data-stage-shape="drafting"]')
    ).toHaveText("Drafting");
    await expectNoAxeViolations(page, { include: '[role="menu"]' });
  });
}
