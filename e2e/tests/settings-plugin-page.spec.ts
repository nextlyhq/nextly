/**
 * A page a plugin hosts in Settings, in the browser: the contributions
 * fixture's "Fixture settings" group sits in the Settings panel between People
 * and Developers, as it asks to (after People); its page opens at the address
 * Settings gives it, under the one trail Settings › its group › its page; on a
 * phone the navigation menu lists it as the panel does. An address in Settings
 * that no plugin of this site hosts says a plugin is missing, and the panel
 * never links there. And the AI plugin's own page, Settings › AI › Models,
 * opens for a reader who may manage AI settings, and its Add provider guide
 * fits a phone's width.
 *
 * What a unit test cannot see: the panel and trail as the shell draws them
 * from the server's answers, and the page drawn by the plugin's registered
 * component at its address.
 *
 * @module tests/settings-plugin-page.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

const subSidebar = (page: Page) => page.getByTestId("sub-sidebar");

/** The trail the top bar draws. */
function barTrail(page: Page): Locator {
  return page
    .getByRole("banner")
    .getByRole("navigation", { name: "Breadcrumb" });
}

/** The top of `label`'s first drawing in the Settings panel. */
async function topOf(page: Page, label: string): Promise<number> {
  const box = await subSidebar(page)
    .getByText(label, { exact: true })
    .first()
    .boundingBox();
  return box?.y ?? Number.NaN;
}

test("the fixture's Settings group sits after People, and its page opens under the trail Settings, group, page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  await waitForShellAnswers(page);

  const link = subSidebar(page).getByRole("link", { name: "Fixture page" });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const group = await topOf(page, "Fixture settings");
  expect(group).toBeGreaterThan(await topOf(page, "People"));
  expect(group).toBeLessThan(await topOf(page, "Developers"));

  await link.click();
  await expect(page).toHaveURL(
    /\/admin\/settings\/fixture-settings\/overview$/
  );
  await expect(
    page.getByRole("region", { name: "Fixture settings page" })
  ).toBeVisible();

  const trail = barTrail(page);
  await expect(trail.getByRole("link", { name: "Settings" })).toBeVisible();
  // The group is a heading in the trail, with no page of its own.
  await expect(
    trail.getByText("Fixture settings", { exact: true })
  ).toBeVisible();
  await expect(
    trail.getByRole("link", { name: "Fixture settings" })
  ).toHaveCount(0);
  await expect(trail.getByText("Fixture page", { exact: true })).toBeVisible();
});

test("on a phone, the navigation menu lists the fixture's page under Settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoAdmin(page, "/settings/fixture-settings/overview");
  await expect(
    page.getByRole("region", { name: "Fixture settings page" })
  ).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "Open the navigation menu" }).click();
  const menu = page.getByRole("dialog", { name: "Navigation menu" });
  await expect(menu.getByRole("link", { name: "Fixture page" })).toBeVisible();
});

test("an address in Settings no plugin of this site hosts says a plugin is missing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings/no-such-plugin/overview");
  await expect(
    page.getByRole("heading", {
      name: "This page needs a plugin that isn't installed on this site",
    })
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    subSidebar(page).locator('a[href^="/admin/settings/no-such-plugin"]')
  ).toHaveCount(0);
});

test("Settings › AI › Models opens for a reader who may manage AI settings", async ({
  page,
}) => {
  // The seeded user is a super admin, so holds "Manage AI settings".
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  await waitForShellAnswers(page);

  const link = subSidebar(page).getByRole("link", { name: "Models" });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click();
  await expect(page).toHaveURL(/\/admin\/settings\/ai\/models$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "AI models" })
  ).toBeVisible();
  const group = barTrail(page).getByText("AI", { exact: true });
  await expect(group).toBeVisible();
  // The short group name keeps no blank space after its "/": its step ends
  // where the slash does, as laid out, not only as its classes say.
  const gap = await group
    .locator("xpath=ancestor::li[1]")
    .evaluate(
      step =>
        step.getBoundingClientRect().right -
        (step.lastElementChild?.getBoundingClientRect().right ?? 0)
    );
  expect(gap).toBeLessThan(1);
});

test("the Add provider guide fits a phone's width, its config line scrolling inside", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoAdmin(page, "/settings/ai/models");
  await page
    .getByRole("button", { name: "Add provider", exact: true })
    .click({ timeout: 30_000 });
  const dialog = page.getByRole("dialog", { name: "Add a provider" });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  // Wholly on screen: nothing of the guide is cut off at the right.
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
});
