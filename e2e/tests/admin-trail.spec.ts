/**
 * Every page's trail follows one model, in the browser.
 *
 * A list, an entry and a Single start at Content, which forwards to the
 * reader's last list and has no page of its own, so it is plain text, never a
 * link. The entry's list is the one step with a page, and so the link. A
 * settings page starts at Settings; the settings root is Settings alone. No
 * trail starts at Dashboard.
 *
 * On a narrow bar the trail keeps only the way back: an entry's list as
 * "< Posts", and on a Single, which has no step with a page, Content as a
 * button that opens the navigation drawer, below the width at which the
 * rail and its panel are on screen.
 *
 * The Single's form claims its document when it opens, so this file holds that
 * document's lock.
 *
 * @module tests/admin-trail.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { createEntry } from "./support/runtime-collection";
import { waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.siteSettings] });

/** The trail the top bar draws. */
function barTrail(page: Page): Locator {
  return page
    .getByRole("banner")
    .getByRole("navigation", { name: "Breadcrumb" });
}

test("a list's trail starts at Content, as text, and names no Dashboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);

  const trail = barTrail(page);
  await expect(trail.getByText("Content", { exact: true })).toBeVisible();
  await expect(trail.getByRole("link", { name: "Content" })).toHaveCount(0);
  await expect(trail.getByText("Dashboard")).toHaveCount(0);
});

test("an entry's trail links only its list, the way back on a narrow bar", async ({
  page,
}) => {
  const title = `Trail post ${Date.now()}`;
  const id = await createEntry(page.request, "posts", { title });

  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/posts/${id}`);
  await waitForShellAnswers(page);
  const trail = barTrail(page);
  await expect(trail.getByText(title)).toBeVisible();
  await expect(trail.getByRole("link")).toHaveCount(1);
  await expect(trail.getByRole("link")).toHaveAttribute(
    "href",
    /\/admin\/collections\/posts$/
  );
  await expect(trail.getByText("Content", { exact: true })).toBeVisible();

  // A phone: the list alone, Content and the entry set aside.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(trail.getByRole("link", { name: /Posts/ })).toBeVisible();
  await expect(trail.getByText("Content", { exact: true })).toBeHidden();
  await expect(trail.getByText(title)).toBeHidden();
});

test("a Single's way back on a phone is Content, which opens the menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoAdmin(page, "/singles/site-settings");
  await waitForShellAnswers(page);

  const trail = barTrail(page);
  await expect(trail.getByRole("link")).toHaveCount(0);
  await trail.getByRole("button", { name: "Content" }).click();
  await expect(
    page.getByRole("dialog", { name: "Navigation menu" })
  ).toBeVisible();
});

test("a Single's Content is plain text where the rail and its panel are on screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/singles/site-settings");
  await waitForShellAnswers(page);

  const trail = barTrail(page);
  await expect(trail.getByText("Content", { exact: true })).toBeVisible();
  await expect(trail.getByRole("button", { name: "Content" })).toHaveCount(0);
  await expect(trail.getByRole("link")).toHaveCount(0);
});

test("the settings root's trail is Settings alone, with no Dashboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/settings");
  await waitForShellAnswers(page);

  const trail = barTrail(page);
  await expect(trail.getByText("Settings", { exact: true })).toHaveAttribute(
    "aria-current",
    "page"
  );
  await expect(trail.getByText("Dashboard")).toHaveCount(0);
});
