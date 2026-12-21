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

test("on a crowded bar, the title is cut short and the way back keeps its whole label", async ({
  page,
}) => {
  const title = `A long trail title that runs past the bar ${Date.now()} and on`;
  const id = await createEntry(page.request, "posts", { title });

  // 1024px: the rail and its panel are on screen, and the editor's controls
  // leave the trail less room than its steps and title together want.
  await page.setViewportSize({ width: 1024, height: 900 });
  await gotoAdmin(page, `/collections/posts/${id}`);
  await waitForShellAnswers(page);
  const trail = barTrail(page);
  const back = trail.getByRole("link", { name: "Posts" });
  await expect(back).toBeVisible();
  // The way back's own step: `has` is matched inside each step, so it is
  // given from the page rather than from the trail.
  const separator = trail
    .locator("li")
    .filter({ has: page.getByRole("link", { name: "Posts" }) })
    .locator('span[aria-hidden="true"]');
  const current = trail.locator('[aria-current="page"]');

  const backBox = await back.boundingBox();
  const separatorBox = await separator.boundingBox();
  const currentBox = await current.boundingBox();
  expect(backBox && separatorBox && currentBox).toBeTruthy();
  // In order along the bar, none drawn over the next.
  expect(backBox!.x + backBox!.width).toBeLessThanOrEqual(separatorBox!.x);
  expect(separatorBox!.x + separatorBox!.width).toBeLessThanOrEqual(
    currentBox!.x
  );
  // The title is the one cut short; the way back's label is whole (within a
  // pixel of rounding: it gives way a hundredth as fast as the title).
  expect(
    await current.evaluate(node => node.scrollWidth > node.clientWidth)
  ).toBe(true);
  expect(
    await back
      .locator("span")
      .last()
      .evaluate(node => node.scrollWidth <= node.clientWidth + 1)
  ).toBe(true);
});

test("a long Content group is cut short, its whole name a tooltip, and the title keeps room", async ({
  page,
}) => {
  const long = "Quarterly investor relations announcements and filings";
  const title = `Group trail post ${Date.now()}`;
  const id = await createEntry(page.request, "posts", { title });
  // The Content menu as the server arranges it, with Posts under a group
  // whose name is longer than the bar has room for.
  await page.route(
    url => url.pathname === "/admin/api/admin-meta/content-menu",
    async route => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        data?: { groups?: unknown[] };
        groups?: unknown[];
      };
      const menu = body.data ?? body;
      menu.groups = [
        {
          kind: "group",
          key: "long-group",
          name: long,
          items: [{ kind: "collection", slug: "posts" }],
        },
      ];
      await route.fulfill({ response, json: body });
    }
  );

  await page.setViewportSize({ width: 1024, height: 900 });
  await gotoAdmin(page, `/collections/posts/${id}`);
  await waitForShellAnswers(page);
  const trail = barTrail(page);
  const group = trail.getByText(long, { exact: true });
  await expect(group).toBeVisible();
  const current = trail.locator('[aria-current="page"]');

  // Cut short within its 10rem, its whole name a tooltip.
  expect(
    await group.evaluate(node => node.scrollWidth > node.clientWidth)
  ).toBe(true);
  await expect(
    trail
      .locator("li")
      .filter({ has: page.getByText(long, { exact: true }) })
      .locator("[title]")
      .first()
  ).toHaveAttribute("title", long);
  const groupBox = await group.boundingBox();
  const currentBox = await current.boundingBox();
  expect(groupBox && currentBox).toBeTruthy();
  expect(groupBox!.width).toBeLessThanOrEqual(160);
  // The title keeps room on the bar, after the group, not under it.
  expect(currentBox!.width).toBeGreaterThan(24);
  expect(groupBox!.x + groupBox!.width).toBeLessThanOrEqual(currentBox!.x);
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
