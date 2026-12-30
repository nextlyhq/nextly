/**
 * Settings on a site where AI is turned off where it is deployed: no AI group
 * and none of the AI package's pages, though it is installed, and one line in
 * the group's place, after People, with no link. The AI access page's own
 * address says the same line, with no level and nothing to change.
 *
 * Runs only on a playground started with `NEXTLY_AI=off`
 * (`E2E_AI_SITE=turned-off`, see e2e/playwright.config.ts).
 */
import { expect } from "@playwright/test";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { test } from "./support/test";

const LINE = "AI is turned off where this site is deployed.";
const THEMES: readonly Theme[] = ["light", "dark"];

for (const theme of THEMES) {
  test(`the Settings panel holds one line after People, and no AI group (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/settings", theme);
    const panel = page.getByTestId("sub-sidebar");
    const line = panel.getByText(LINE);
    await expect(line).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText("AI", { exact: true })).toHaveCount(0);
    await expect(panel.locator('a[href^="/admin/settings/ai/"]')).toHaveCount(
      0
    );

    const top = async (text: string) =>
      (await panel.getByText(text, { exact: true }).first().boundingBox())?.y ??
      Number.NaN;
    expect(await top(LINE)).toBeGreaterThan(await top("Roles"));
    expect(await top(LINE)).toBeLessThan(await top("Developers"));
    await expectNoAxeViolations(page);
  });

  test(`the page's own address says so, with no level and no control (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAdmin(page, "/settings/ai/access", theme);
    await expect(
      page.getByRole("heading", { level: 1, name: "AI access" })
    ).toBeVisible();
    await expect(page.locator("main").getByText(LINE)).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(0);
    await expectNoAxeViolations(page);
  });
}
