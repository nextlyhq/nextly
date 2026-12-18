/**
 * Where a click on Content lands: the list the person last opened from the
 * Content panel, kept for them on the server, so it outlives the page; and
 * where `/admin/content`, `/admin/collections` and `/admin/singles` go, which
 * is the same place.
 *
 * Every signed-in reader of the e2e site may read its public collections, so
 * none has nothing to open of their own. The page saying so is reached by
 * answering the Content menu's read with empty lists, which is everything
 * where Content lands rests on in this site (no plugin places an item under
 * Collections or Singles here).
 *
 * The list kept is the panel's last collection, never its first, so a landing
 * that always opened the first item would not pass.
 *
 * @module tests/content-landing.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { mainColumnBox, waitForShellAnswers } from "./support/shell-geometry";
import { test } from "./support/test";

/** The three addresses that lead where Content does. */
const OLD_ADDRESSES = ["/content", "/collections", "/singles"] as const;

/** The rail's link to a section, at the wide layout. */
const railLink = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("link", { name, exact: true });

/** The Content panel's links to a collection's list, in the order it draws them. */
async function panelCollectionLists(page: Page): Promise<string[]> {
  const hrefs = await page
    .getByTestId("sub-sidebar")
    .getByRole("navigation", { name: "Content" })
    .locator('a[href^="/admin/collections/"]')
    .evaluateAll(links => links.map(link => link.getAttribute("href") ?? ""));
  return hrefs.filter(href => /^\/admin\/collections\/[^/]+$/.test(href));
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("Content opens the list last opened from its panel, and so do its three old addresses", async ({
  page,
}) => {
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await railLink(page, "Content").click();
  await waitForShellAnswers(page);

  // Read once the panel's rows have arrived, not before they are drawn.
  await expect
    .poll(async () => (await panelCollectionLists(page)).length, {
      message: "the panel lists two collections or more",
    })
    .toBeGreaterThan(1);
  const lists = await panelCollectionLists(page);
  const kept = lists[lists.length - 1];
  // The separating property: the list kept is not where an empty memory lands.
  expect(kept).not.toBe(lists[0]);

  // The click keeps the list on the server; the reloads below read it there,
  // so they wait for that write to be answered. A click on the list already
  // kept writes nothing, so the first is kept through the API first and the
  // page loaded again to read it: the click below always writes.
  const firstKey = `collection:${lists[0]?.split("/").at(-1) ?? ""}`;
  const reset = await page.request.patch("/admin/api/me/preferences", {
    data: { contentLastList: firstKey },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(reset.ok(), await reset.text()).toBe(true);
  await page.reload();
  await waitForShellAnswers(page);
  await expect
    .poll(async () => (await panelCollectionLists(page)).length)
    .toBeGreaterThan(1);
  const keptKey = `collection:${kept.split("/").at(-1) ?? ""}`;
  const keptOnServer = page.waitForResponse(
    response =>
      response.url().endsWith("/me/preferences") &&
      response.request().method() === "PATCH" &&
      (response.request().postData() ?? "").includes(keptKey) &&
      response.ok()
  );
  await page.getByTestId("sub-sidebar").locator(`a[href="${kept}"]`).click();
  await page.waitForURL(url => url.pathname === kept);

  // Away, then Content again: the kept list, not the panel's first.
  await railLink(page, "Settings").click();
  await page.waitForURL(/\/admin\/settings/);
  await waitForShellAnswers(page);
  await railLink(page, "Content").click();
  await page.waitForURL(url => url.pathname === kept);

  // The rail links to Content's own address, which forwards in place of
  // itself: one Back returns to Settings, not to the address in between.
  await page.goBack();
  await page.waitForURL(/\/admin\/settings/);
  await page.goForward();
  await page.waitForURL(url => url.pathname === kept);
  await waitForShellAnswers(page);

  // On the kept list, Content again: one history entry, ending on that list.
  const before = await page.evaluate(() => history.length);
  await railLink(page, "Content").click();
  await expect
    .poll(() => page.evaluate(() => [history.length, location.pathname]))
    .toEqual([before + 1, kept]);

  // A fresh page reads the kept list from the server, and each old address
  // leads to it, in place of itself so Back skips the bounce.
  await keptOnServer;
  for (const address of OLD_ADDRESSES) {
    await gotoAdmin(page, address);
    await page.waitForURL(url => url.pathname === kept);
  }
});

/**
 * Answer the Content menu's read with no collection, no Single and no heading,
 * and the admin's workspace metadata, which lists the plugins, with none
 * (the panel places plugins' menu items under those headings too), the rest
 * of each real answer kept.
 */
async function nothingInTheMenu(page: Page): Promise<void> {
  await emptyTheAnswer(page, "/admin/api/admin-meta/content-menu", menu => {
    menu.collections = [];
    menu.singles = [];
    menu.groups = [];
  });
  const noPlugins = (meta: Record<string, unknown>): void => {
    meta.plugins = [];
  };
  // The page reads it first in the batched startup request, as one part of
  // several, and on its own only when it reads it again.
  await emptyTheAnswer(page, "/admin/api/startup", startup => {
    for (const part of Array.isArray(startup.parts) ? startup.parts : []) {
      const { path, body } = part as { path?: unknown; body?: unknown };
      if (path === "/admin-meta/workspace" && isRecord(body)) {
        noPlugins(isRecord(body.data) ? body.data : body);
      }
    }
  });
  await emptyTheAnswer(page, "/admin/api/admin-meta/workspace", noPlugins);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Answer reads of `path` with the real answer, changed by `change`. */
async function emptyTheAnswer(
  page: Page,
  path: string,
  change: (answer: Record<string, unknown>) => void
): Promise<void> {
  await page.route(
    url => url.pathname === path,
    async route => {
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      change(
        (body.data !== null && typeof body.data === "object"
          ? body.data
          : body) as Record<string, unknown>
      );
      await route.fulfill({ response, json: body });
    }
  );
}

test("a reader with nothing to open is told so at all three addresses, with no empty column", async ({
  page,
}) => {
  await nothingInTheMenu(page);
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  // The stub took: the playground's plugin is gone from the rail too, once
  // the rail is drawn (a count of none would pass before it is).
  await expect(railLink(page, "Dashboard")).toBeVisible();
  await expect(railLink(page, "Places")).toHaveCount(0);
  // The dashboard owns no panel: its column starts at the rail's edge.
  const atTheRail = await mainColumnBox(page);
  for (const address of OLD_ADDRESSES) {
    await gotoAdmin(page, address);
    await waitForShellAnswers(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "No content you can open" })
    ).toBeVisible();
    // No redirect: the page stays at the address asked.
    expect(new URL(page.url()).pathname).toBe(`/admin${address}`);
    // And no empty panel column beside the rail.
    expect((await mainColumnBox(page)).x).toBe(atTheRail.x);
  }
});

test("a new Post starts from the command palette's New Post and from the Posts list's New", async ({
  page,
}) => {
  const createPost = /\/admin\/collections\/posts\/create$/;
  await gotoAdmin(page, "/");
  await waitForShellAnswers(page);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();
  await page.keyboard.type("New Post");
  await page.keyboard.press("Enter");
  await page.waitForURL(createPost);

  await gotoAdmin(page, "/collections/posts");
  await waitForShellAnswers(page);
  // The list's New is a button, which opens the create form (or a dialog,
  // for a view that declares one; Posts declares none).
  await page.getByRole("button", { name: "New post", exact: true }).click();
  await page.waitForURL(createPost);
});
