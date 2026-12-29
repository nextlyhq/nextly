/**
 * A plugin's page declared with `frame: "solo"`, in a browser: opened by its
 * address, it is drawn in the approval page's bar and card alone, with none of
 * the admin's rail, panel, top bar or phone menu, at 390 and 1440 px in light
 * and dark, held to axe's WCAG 2.2 AA scan. Its plugin's other page keeps the
 * admin's frame, and the bar's mark leads back to the admin.
 *
 * The page is the playground's placement fixture's
 * (`apps/playground/src/plugins/placement-fixture`).
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { test } from "./support/test";

const PLUGIN = "/plugins/placement-fixture-unplaced";
const THEMES: readonly Theme[] = ["light", "dark"];

/** The admin's own rail, as the shell draws it. */
const rail = (page: Page) => page.locator("aside[data-shell-answers]");
/** The button that opens the menu on a phone. */
const phoneMenu = (page: Page) =>
  page.getByRole("button", { name: "Open the navigation menu" });

for (const theme of THEMES) {
  for (const width of [390, 1440]) {
    test(`is drawn alone, in the approval page's bar and card, at ${width} px (${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await gotoAdmin(page, `${PLUGIN}/solo`, theme);
      await expect(
        page.getByRole("heading", { name: "Placement fixture: solo" })
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByRole("img", { name: /^Signed in as / })
      ).toBeVisible();
      await expect(page.getByRole("main")).toHaveCount(1);
      await expect(page.getByRole("banner")).toHaveCount(1);
      await expect(rail(page)).toHaveCount(0);
      await expect(phoneMenu(page)).toHaveCount(0);
      await expectNoAxeViolations(page);
    });
  }
}

test("leaves its plugin's other page in the admin's frame, and its mark leads back there", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The control for the absences above: the frame is there to be found.
  await gotoAdmin(page, `${PLUGIN}/hub`);
  await expect(rail(page)).toBeVisible({ timeout: 30_000 });

  await gotoAdmin(page, `${PLUGIN}/solo`);
  await page.getByRole("link", { name: "Go to the admin" }).click();
  await expect(page).toHaveURL(/\/admin\/?$/);
  await expect(rail(page)).toBeVisible();
});
