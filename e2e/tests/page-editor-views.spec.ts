/**
 * The page editor's two views of one page, in a browser: "Page | Details" in
 * one top bar. A block edited in Page and a field changed in Details survive
 * switching back and forth, with the selected block, the canvas zoom and
 * scroll, the place in the fields, Undo and the errors on screen kept; no
 * save request is made and the leave guard never asks. The view is in the
 * address, so a reload and Back open the view they name. Only the canvas's
 * tools step aside in Details, where the form's side panel stands beside the
 * fields and the page is one line among them, with the way back to it. A
 * Single that opens in the builder has the same.
 *
 * @module tests/page-editor-views.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import {
  block,
  clickBlock,
  selection,
  settledBlock,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { pageDetails } from "./support/settings-doors";
import { test } from "./support/test";

// One test opens the Homepage in the builder, which claims it: holding its
// lock keeps other files off it and frees it from a file that ran before.
test.describe.configure({ lock: [LOCK.homepage] });

const API = "/admin/api";

/** What the fixture's Summary rule says when a publish refuses it. */
const SUMMARY_RULE = "A summary can't hold < or >.";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** A page tall enough to scroll, so its scroll can be kept. */
async function seedPage(page: Page, name: string): Promise<string> {
  await gotoAdmin(page, "/");
  const nodes = Array.from({ length: 24 }, (_, index) => ({
    id: `h${index}`,
    type: "core/heading",
    version: 1,
    props: { text: `Heading ${index}`, level: "h2" },
  }));
  const made = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `${name} ${STAMP}`,
      slug: `${name.toLowerCase().replaceAll(" ", "-")}-${STAMP}`,
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(made.ok(), `creating the page: ${made.status()}`).toBe(true);
  return ((await made.json()) as { item: { id: string } }).item.id;
}

const canvas = (page: Page): Locator =>
  page.getByRole("region", { name: "Canvas" });

const viewSwitch = (page: Page, name: "Page" | "Details"): Locator =>
  page.getByRole("group", { name: "View" }).getByRole("button", { name });

async function openBuilder(page: Page, id: string, query = ""): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(
    page,
    `/collections/pages/${id}/builder?field=content${query}`
  );
}

/** The canvas's own scroll, read from whatever scrolls inside it. */
function canvasScroll(page: Page): Promise<number> {
  return canvas(page).evaluate(region => {
    const scroller = [region, ...region.querySelectorAll("*")].find(
      element => element.scrollHeight > element.clientHeight + 4
    );
    return scroller?.scrollTop ?? 0;
  });
}

async function scrollCanvas(page: Page, by: number): Promise<void> {
  await canvas(page).evaluate((region, delta) => {
    const scroller = [region, ...region.querySelectorAll("*")].find(
      element => element.scrollHeight > element.clientHeight + 4
    );
    scroller?.scrollBy(0, delta);
  }, by);
}

const zoom = (page: Page): Locator =>
  page.getByRole("button", { name: /^Canvas zoom/ });

test.describe("Page | Details", () => {
  test("keeps every change, the selection, zoom, scroll and Undo across switches, saving and asking nothing", async ({
    page,
  }) => {
    const id = await seedPage(page, "Two views");
    await openBuilder(page, id);
    await expect(canvas(page)).toBeVisible({ timeout: 60_000 });
    await expect(viewSwitch(page, "Page")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    // Any write of the page, and the leave guard, are watched throughout.
    const writes: string[] = [];
    page.on("request", request => {
      // A save of the page; a recovery point (`/autosave`) is not one.
      if (
        new URL(request.url()).pathname.endsWith(`/entries/${id}`) &&
        ["PATCH", "PUT"].includes(request.method())
      ) {
        writes.push(request.method());
      }
    });

    // In Page: edit a block's text from the right panel (one edit), zoom
    // in, scroll.
    await settledBlock(page, "h1");
    await clickBlock(page, "h1");
    await expect.poll(() => selection(page)).toEqual(["h1"]);
    const selected = await selection(page);
    const text = page
      .getByRole("complementary", { name: "Right panel" })
      .getByRole("textbox", { name: "Text", exact: true });
    // Typed as an author types into the field, which is a text editor.
    await text.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(`Edited in Page ${STAMP}`);
    await page.keyboard.press("Tab");
    await expect(await block(page, "h1")).toContainText(
      `Edited in Page ${STAMP}`
    );
    await page.getByRole("button", { name: "Zoom in" }).click();
    const zoomed = await zoom(page).getAttribute("aria-label");
    await scrollCanvas(page, 300);
    const scrolled = await canvasScroll(page);
    expect(scrolled).toBeGreaterThan(0);

    // The bar's own controls stay where they are in both views.
    const publish = page
      .locator('[data-topbar="end"]')
      .getByRole("button", { name: "Publish", exact: true });
    const where = async (): Promise<number[]> => {
      const switchBox = await viewSwitch(page, "Page").boundingBox();
      const publishBox = await publish.boundingBox();
      return [switchBox?.x ?? -1, publishBox?.x ?? -1];
    };
    const inPage = await where();

    // Details: the fields, with only the canvas's tools gone from the bar.
    await viewSwitch(page, "Details").click();
    const details = pageDetails(page);
    await expect(details).toBeVisible();
    await expect(new URL(page.url()).searchParams.get("view")).toBe("details");
    await expect(zoom(page)).toBeHidden();
    // To within a pixel: the title's cut-off is measured afresh.
    const inDetails = await where();
    inDetails.forEach((x, index) =>
      expect(Math.abs(x - (inPage[index] ?? 0))).toBeLessThanOrEqual(1)
    );
    await expect(
      page.getByRole("button", { name: "Right panel" })
    ).toBeHidden();
    await expect(
      page.getByRole("navigation", { name: "Editor panels" })
    ).toBeHidden();
    await expect(
      page
        .locator('[data-topbar="end"]')
        .getByRole("button", { name: "Preview", exact: true })
    ).toBeVisible();
    const summary = details.getByRole("textbox", { name: "Summary" });
    await summary.fill(`Changed in Details ${STAMP}`);
    await details.evaluate(element => element.scrollBy(0, 200));
    const fieldsScroll = await details.evaluate(element => element.scrollTop);

    // Back to Page: the edit, the selection, the zoom and the scroll kept.
    await viewSwitch(page, "Page").click();
    await expect(canvas(page)).toBeVisible();
    await expect(await block(page, "h1")).toContainText(
      `Edited in Page ${STAMP}`
    );
    expect(await selection(page)).toEqual(selected);
    await expect(zoom(page)).toHaveAttribute("aria-label", zoomed ?? "");
    expect(await canvasScroll(page)).toBe(scrolled);

    // Details again: the field's change and the place in the fields kept.
    await viewSwitch(page, "Details").click();
    await expect(summary).toHaveValue(`Changed in Details ${STAMP}`);
    expect(await details.evaluate(element => element.scrollTop)).toBe(
      fieldsScroll
    );

    // Undo, from the bar, still takes the block edit back.
    await viewSwitch(page, "Page").click();
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(await block(page, "h1")).toContainText("Heading 1");
    await expect(await block(page, "h1")).not.toContainText("Edited in Page");

    // Nothing was saved, and nothing asked.
    expect(writes).toEqual([]);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });

  test("opens the view the address names, on a reload and Back", async ({
    page,
  }) => {
    const id = await seedPage(page, "Address");
    await openBuilder(page, id, "&view=details");
    await expect(pageDetails(page)).toBeVisible({ timeout: 60_000 });
    await expect(viewSwitch(page, "Details")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await page.reload();
    await expect(pageDetails(page)).toBeVisible({ timeout: 60_000 });

    await viewSwitch(page, "Page").click();
    await expect(canvas(page)).toBeVisible();
    await page.goBack();
    await expect(pageDetails(page)).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });

  test("keeps the errors a refused publish put on screen across a switch", async ({
    page,
  }) => {
    const id = await seedPage(page, "Errors kept");
    await openBuilder(page, id, "&view=details");
    const details = pageDetails(page);
    await expect(details).toBeVisible({ timeout: 60_000 });
    // The fixture's Summary refuses < and > when the page is published.
    await details.getByRole("textbox", { name: "Summary" }).fill("<b>Big</b>");
    await page
      .locator('[data-topbar="end"]')
      .getByRole("button", { name: "Publish", exact: true })
      .click();
    const rule = details.getByText(SUMMARY_RULE);
    await expect(rule).toBeVisible();

    await viewSwitch(page, "Page").click();
    await viewSwitch(page, "Details").click();
    await expect(rule).toBeVisible();
    await expect(details.getByRole("textbox", { name: "Summary" })).toHaveValue(
      "<b>Big</b>"
    );
  });

  test("shows the form's side panel beside the fields, and the page as one line that goes back to it", async ({
    page,
  }) => {
    const id = await seedPage(page, "Side panel");
    // The form's own panel, for what Details has to match.
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, `/collections/pages/${id}`);
    const panel = page.getByRole("complementary", { name: "Document panel" });
    await expect(panel).toBeVisible({ timeout: 60_000 });
    const sectionsShown = (): Promise<string[]> =>
      panel
        .locator("[data-panel-section]")
        .filter({ visible: true })
        .evaluateAll(sections =>
          sections.map(
            section => section.getAttribute("data-panel-section") ?? ""
          )
        );
    await expect.poll(sectionsShown).toContain("Details");
    const onTheForm = await sectionsShown();

    await openBuilder(page, id, "&view=details");
    const details = pageDetails(page);
    await expect(details).toBeVisible({ timeout: 60_000 });
    await expect.poll(sectionsShown).toEqual(onTheForm);
    // Beside the fields: it starts where their column ends.
    const fields = await details
      .getByRole("textbox", { name: "Summary" })
      .boundingBox();
    const beside = await panel.boundingBox();
    expect(beside?.x ?? 0).toBeGreaterThanOrEqual(
      (fields?.x ?? 0) + (fields?.width ?? 0)
    );

    // The count follows the canvas, not the saved page.
    const line = details.getByText(/^Page content and layout · /);
    await expect(line).toHaveText("Page content and layout · 24 sections");
    await details.getByRole("button", { name: "Edit on page" }).click();
    await expect(canvas(page)).toBeVisible();
    await clickBlock(page, "h1");
    await expect.poll(() => selection(page)).toEqual(["h1"]);
    await page.keyboard.press("Delete");
    await viewSwitch(page, "Details").click();
    await expect(line).toHaveText("Page content and layout · 23 sections");
  });

  test("gives a Single that opens in the builder the same Details", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(
      page,
      "/singles/homepage/builder?field=layout&view=details"
    );
    const details = pageDetails(page);
    await expect(details).toBeVisible({ timeout: 60_000 });
    const panel = details.getByRole("complementary", {
      name: "Document panel",
    });
    await expect(
      panel.getByRole("region", { name: "What this is" })
    ).toBeVisible();
    await expect(panel.getByRole("region", { name: "Details" })).toBeVisible();
    await expect(
      details.getByText(/^Page content and layout · \S/)
    ).toBeVisible();
    await details.getByRole("button", { name: "Edit on page" }).click();
    await expect(canvas(page)).toBeVisible();
  });
});
