/**
 * Adding a Collection list, selecting it and changing what it shows keeps
 * the editor as it is: nothing reloads the admin, nothing mounts the builder
 * afresh, and the selection, the open Layers panel and the canvas's scroll
 * stay where they were.
 *
 * A list with no source asks "Show entries from" over the canvas, measured
 * against the block it stands for. A measure that never settled once made
 * React stop the editor ("Maximum update depth exceeded"), and the boundary
 * around it mounted the whole builder again, which looked to the author like
 * the page reloading. The page here is long and the list goes at its end, so
 * the chooser is measured after the canvas scrolls to it.
 *
 * @module tests/builder-collection-list-no-remount.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { layerRow, openLayers, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { CANVAS_FRAME, canvasBlock, canvasFrame } from "./support/canvas-frame";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";
const POSTS = "/admin/api/collections/posts/entries";

/** A unique suffix for this run's names. */
const stamp = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** The last block of the long page, which the list is added after. */
const LAST = "00000000-0000-4000-8000-00000099b2ff";

/** A policy-like page: a heading and many paragraphs, taller than the canvas. */
function longPage(): Record<string, unknown> {
  const paragraph =
    "Items may be returned within thirty days of delivery for a full refund, " +
    "provided they are unused and in their original packaging. Refunds are " +
    "made to the original method of payment within ten working days.";
  const nodes: Record<string, unknown>[] = [
    {
      id: "00000000-0000-4000-8000-00000099b200",
      type: "core/heading",
      version: 1,
      props: { text: "Refund policy", level: "h1" },
    },
  ];
  for (let n = 1; n <= 50; n += 1) {
    nodes.push({
      id:
        n === 50
          ? LAST
          : `00000000-0000-4000-8000-00000099b2${String(n).padStart(2, "0")}`,
      type: "core/text",
      version: 1,
      props: { text: `${String(n)}. ${paragraph}` },
    });
  }
  return { formatVersion: 1, kind: "page", nodes };
}

async function createPage(request: APIRequestContext): Promise<string> {
  const run = stamp();
  const created = await request.post(PAGES, {
    data: {
      title: `Refund policy ${run}`,
      slug: `refund-policy-${run}`,
      status: "draft",
      content: longPage(),
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** A published post, so the list has an entry to show. */
async function onePost(request: APIRequestContext): Promise<void> {
  const run = stamp();
  const created = await request.post(POSTS, {
    data: {
      title: `No remount post ${run}`,
      slug: `no-remount-${run}`,
      status: "published",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
}

/** How far the canvas's page is scrolled. */
async function canvasScroll(page: Page): Promise<number> {
  const frame = await page.locator(CANVAS_FRAME).elementHandle();
  const content = await frame?.contentFrame();
  if (content === null || content === undefined) {
    throw new Error("[e2e] the canvas has no frame");
  }
  return content.evaluate(() => window.scrollY);
}

/**
 * Marks the admin's window and the builder's canvas region, so a reload (the
 * window's mark gone) and a remount (the region's mark gone) are told apart
 * from an editor that simply drew again.
 */
async function markEditor(page: Page, mark: string): Promise<void> {
  await page.evaluate(value => {
    Reflect.set(window, "__nxNoRemount", value);
  }, mark);
  await page
    .getByRole("region", { name: "Canvas" })
    .evaluate((region, value) => {
      region.setAttribute("data-e2e-mounted", value);
    }, mark);
}

async function expectSameEditor(page: Page, mark: string): Promise<void> {
  expect(
    await page.evaluate(() => Reflect.get(window, "__nxNoRemount") as unknown)
  ).toBe(mark);
  await expect(page.getByRole("region", { name: "Canvas" })).toHaveAttribute(
    "data-e2e-mounted",
    mark
  );
}

test.describe("a Collection list keeps the editor mounted", () => {
  test.describe.configure({ timeout: 180_000 });

  test("adding, selecting and re-sourcing a list at the end of a long page", async ({
    page,
  }) => {
    const failures: string[] = [];
    page.on("pageerror", error => failures.push(error.message));
    page.on("console", message => {
      // React's words in development, its error number in production.
      if (
        message.type() === "error" &&
        /update depth|error #185/i.test(message.text())
      ) {
        failures.push(message.text());
      }
    });

    await onePost(page.request);
    const id = await createPage(page.request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const mark = stamp();
    await markEditor(page, mark);

    // The page's last paragraph selected on the canvas, then a Collection
    // list added after it from the Add panel.
    await canvasBlock(page, LAST).click();
    await expect.poll(() => selection(page)).toEqual([LAST]);
    await page
      .getByRole("navigation", { name: "Editor panels" })
      .getByRole("button", { name: "Add", exact: true })
      .click();
    await page
      .getByRole("option", { name: "Collection list", exact: true })
      .click();
    const chooser = page.locator(".nx-first-add__plate");
    const sources = chooser.getByRole("group", { name: "Show entries from" });
    await expect(sources).toBeVisible();
    const [list] = await selection(page);
    if (list === undefined || list === LAST) throw new Error("no new list");
    await expectSameEditor(page, mark);

    // Its layer clicked: still the same editor, the list still selected.
    await openLayers(page);
    await expect(layerRow(page, list)).toBeVisible();
    await layerRow(page, list).click();
    await expect(sources).toBeVisible();
    await expectSameEditor(page, mark);
    expect(await selection(page)).toEqual([list]);

    // A source picked on the canvas, then changed in the block's settings.
    await sources.getByRole("button", { name: "Posts", exact: true }).click();
    await chooser.getByRole("button", { name: "Skip" }).click();
    // Scrolled down to the list at the page's end; a builder mounted afresh
    // would start again at the top.
    await expect.poll(() => canvasScroll(page)).toBeGreaterThan(0);
    const inspector = page.locator(".nx-inspector");
    await inspector
      .getByRole("button", { name: "Show entries from Posts" })
      .click();
    await page
      .getByRole("listbox", { name: "Sources" })
      .getByRole("option", { name: /^Categories/ })
      .click();
    await expect(
      inspector.getByRole("button", { name: "Show entries from Categories" })
    ).toBeVisible();

    await expectSameEditor(page, mark);
    expect(await selection(page)).toEqual([list]);
    await expect(page.getByRole("tree", { name: "Layers" })).toBeVisible();
    expect(await canvasScroll(page)).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });

  test("a builder that fails waits for Try again, then draws the page again", async ({
    page,
  }) => {
    const id = await createPage(page.request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    const mark = stamp();
    await page.evaluate(value => {
      Reflect.set(window, "__nxNoRemount", value);
    }, mark);

    // Every box the canvas's page is asked for fails from now on, so the
    // canvas's next measure throws while React draws it.
    const frame = await page.locator(CANVAS_FRAME).elementHandle();
    const content = await frame?.contentFrame();
    if (content === null || content === undefined) {
      throw new Error("[e2e] the canvas has no frame");
    }
    await content.evaluate(() => {
      Element.prototype.getBoundingClientRect = () => {
        throw new Error("[e2e] measuring fails");
      };
    });

    // The window resized: the canvas measures again, and that throws. The
    // failure is said, and stays: nothing mounts the builder again on its
    // own.
    await page.setViewportSize({ width: 1400, height: 900 });
    const failed = page.getByRole("alert").filter({
      hasText: "This plugin component failed to load.",
    });
    await expect(failed).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(1_000);
    await expect(failed).toBeVisible();

    // Try again draws a new canvas, whose frame measures as usual, with the
    // page as it was, in the same window.
    await failed.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      canvasFrame(page).getByRole("heading", { name: "Refund policy" })
    ).toBeVisible();
    expect(
      await page.evaluate(() => Reflect.get(window, "__nxNoRemount") as unknown)
    ).toBe(mark);
  });
});
