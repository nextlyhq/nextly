/**
 * A past version reads in the editor's own layout, with what it changed marked.
 *
 * Drawn against a document whose fields sit in a group and in an embedded
 * field group, because those are the layouts a version shown "in the editor's
 * own layout" has to keep. Two widths, because the actions move: on a wide
 * screen Back to current and Restore… take Save's and Publish's
 * places in the document bar, and on a phone they sit in a bar at the bottom.
 *
 * The document and its second version are written through the API, so what
 * the test watches is history, not the editor's create flow.
 */
import { expect, type Page } from "@playwright/test";

import { includingHidden, test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";

const ENTRIES = "/admin/api/collections/history-notes/entries";

/** A note saved twice: the summary and the group's subtitle change between. */
async function noteWithTwoVersions(page: Page): Promise<string> {
  const stamp = Date.now();
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `History note ${stamp}`,
      summary: "as first written",
      details: { subtitle: "first subtitle", byline: "Ana" },
      seo: { metaTitle: "unchanged meta" },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };
  const updated = await page.request.patch(`${ENTRIES}/${item.id}`, {
    data: {
      summary: "as it stands now",
      details: { subtitle: "second subtitle", byline: "Ana" },
      _overwrite: true,
    },
  });
  expect(updated.ok(), await updated.text()).toBe(true);
  return item.id;
}

/** Open History and choose the newest version, the one with changes. */
async function showNewestVersion(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/history-notes/${id}?history=1`);
  const rows = page.getByRole("button", { name: /Version \d+/ });
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await rows.first().click();
  await expect(page.getByRole("region", { name: "Comparison" })).toBeVisible({
    timeout: 30_000,
  });
}

/** The labels of the fields marked changed, in the order they are drawn. */
async function changedFields(page: Page): Promise<string[]> {
  const labels = await page
    .getByRole("region", { name: /, changed$/ })
    .evaluateAll(regions =>
      regions.map(region => region.getAttribute("aria-label") ?? "")
    );
  return labels.map(label => label.replace(/, changed$/, ""));
}

test.describe("a past version in the editor", () => {
  test("on a wide screen: marked in its layout, with its actions in the title bar", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await noteWithTwoVersions(page);
    await showNewestVersion(page, id);
    // A version read in the editor, as an assistive technology reads it: the
    // page's content, where history draws the version and its changes.
    await expectNoAxeViolations(page, { include: "main" });

    // The two fields the second save changed, marked in the form's order; the
    // embedded field group did not change, so it is folded away.
    await expect
      .poll(() => changedFields(page))
      .toEqual(["Summary", "Details"]);
    await expect(
      page
        .getByRole("region", { name: "Comparison" })
        .getByText(/^2 of \d+ fields changed$/)
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Show \d+ unchanged fields?$/ })
    ).toBeVisible();

    // Back to current and Restore… stand where Save and Publish
    // do, in the admin's top bar, where an open document draws its controls;
    // nothing that would act on the live document stays in view.
    const header = page.getByRole("banner");
    await expect(
      header.getByRole("button", { name: "Restore…" })
    ).toBeVisible();
    await expect(
      header.getByRole("button", { name: /^save draft$/i })
    ).toHaveCount(0);

    // Back to current returns the live document.
    await header.getByRole("button", { name: "Back to current" }).click();
    await expect(page.getByRole("region", { name: "Comparison" })).toHaveCount(
      0
    );
    await expect(
      page.getByRole("textbox", { name: "Summary", exact: true })
    ).toHaveValue("as it stands now");
  });

  test("on a wide screen: side by side puts a change's two sides in columns", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await noteWithTwoVersions(page);
    await showNewestVersion(page, id);
    const summary = page.getByRole("region", { name: "Summary, changed" });
    await expect(summary).toBeVisible();

    const toggle = page.getByRole("radio", { name: "Side by side" });
    if ((await toggle.getAttribute("aria-checked")) !== "true") {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    // Each side is the cell its caption heads, the version it shows by
    // name. In columns they share a row, the newer to the right of the
    // older; stacked, the newer would sit below.
    const side = (caption: string) =>
      summary.getByText(caption, { exact: true }).locator("..").boundingBox();
    await expect
      .poll(async () => {
        const [before, after] = await Promise.all([
          side("Version 1"),
          side("Version 2"),
        ]);
        if (!before || !after) return "unmeasured";
        return Math.abs(after.y - before.y) < 4 && after.x > before.x + 100
          ? "columns"
          : "stacked";
      })
      .toBe("columns");
  });

  test("on a phone: the version's actions in a bar at the bottom", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const id = await noteWithTwoVersions(page);
    await showNewestVersion(page, id);

    const bar = page.getByRole("toolbar", { name: "Version actions" });
    await expect(bar).toBeVisible();
    await expect(
      bar.getByRole("button", { name: "Restore this version" })
    ).toBeVisible();
    await expect(bar.getByText("1 of 2")).toBeVisible();
    // The way back to the list leads the version, where the panel stepped
    // aside for it.
    await expect(
      page
        .getByRole("region", { name: "Comparison" })
        .getByRole("button", { name: "History" })
    ).toBeVisible();

    await bar.getByRole("button", { name: "Back to current" }).click();
    await expect(bar).toHaveCount(0);
  });

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`at ${width}px: the first change is in view, with nothing of the live document above it`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const id = await noteWithTwoVersions(page);
      // The same locator, with History open and no version chosen: the live
      // document's id line is there, so its absence below is the version's
      // doing and not a locator that finds nothing.
      await gotoAdmin(page, `/collections/history-notes/${id}?history=1`);
      const rows = page.getByRole("button", { name: /Version \d+/ });
      await expect(rows.first()).toBeVisible({ timeout: 30_000 });
      const idLine = includingHidden(page).getByText("ID:", { exact: true });
      await expect(idLine).toHaveCount(1);
      await rows.first().click();
      await expect(
        page.getByRole("region", { name: "Comparison" })
      ).toBeVisible({ timeout: 30_000 });

      // The live title, its address and its id line step aside.
      await expect(
        page.getByRole("textbox", { name: "Title", exact: true })
      ).toHaveCount(0);
      await expect(idLine).toHaveCount(0);
      // The first change is on screen without scrolling.
      const first = page.getByRole("region", { name: /, changed$/ }).first();
      await expect(first).toBeVisible();
      const box = await first.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeLessThan(height);
      // The version says what it was, not what the document is now.
      await expect(
        page.getByRole("region", { name: "Comparison" }).getByText(/· v\d+$/)
      ).toBeVisible();
    });
  }

  for (const width of [1024, 1440]) {
    test(`at ${width}px with History open: History keeps its word and shows as pressed`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const id = await noteWithTwoVersions(page);
      await gotoAdmin(page, `/collections/history-notes/${id}?history=1`);

      const history = page
        .getByRole("banner")
        .getByRole("button", { name: "History" });
      await expect(history).toBeVisible({ timeout: 30_000 });
      await expect(history).toHaveAttribute("aria-pressed", "true");
      // The word itself is shown, not only spoken.
      await expect(history.getByText("History", { exact: true })).toBeVisible();
    });
  }

  test("at 1024px with History open: a 60-character title shows in full, and the trail carries it whole", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    const title =
      "A title written long enough to be cut in the top bar's trail";
    expect(title.length).toBe(60);
    const created = await page.request.post(ENTRIES, {
      data: { title, summary: "a summary" },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { item } = (await created.json()) as { item: { id: string } };

    await gotoAdmin(page, `/collections/history-notes/${item.id}?history=1`);
    const field = page.getByRole("textbox", { name: "Title", exact: true });
    await expect(field).toHaveValue(title, { timeout: 30_000 });
    // In full below the top row, on as many lines as it takes: no line of it
    // scrolled out of the box, to the side or below. The letters themselves
    // reach a pixel or two past their line, so half a line is what counts.
    expect(
      await field.evaluate(element => {
        const line = Number.parseFloat(getComputedStyle(element).lineHeight);
        return (
          element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight - element.clientHeight < line / 2
        );
      })
    ).toBe(true);
    // The trail's last item may be cut on screen; what it holds is whole.
    await expect(
      page
        .getByRole("navigation", { name: "Breadcrumb" })
        .locator('[aria-current="page"]')
    ).toHaveText(title);
  });

  test("compares with another baseline in place, and a reload keeps it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await notePublishedThenDrafted(page);
    // The first draft, version 2: against the version before it, the summary
    // alone changed.
    await gotoAdmin(page, `/collections/history-notes/${id}?history=1`);
    const second = page.getByRole("button", { name: /Version 2\b/ });
    await expect(second).toBeVisible({ timeout: 30_000 });
    await second.click();
    const bar = page.getByRole("region", { name: "Comparison" });
    await expect(bar).toBeVisible({ timeout: 30_000 });
    const picker = bar.getByRole("combobox", { name: "Compared with" });
    await expect(picker).toHaveText(/The version before it \(default\)/);
    await expect.poll(() => changedFields(page)).toEqual(["Summary"]);

    // Against the current draft, version 3, it is the details that differ:
    // both drafts hold the same summary.
    await picker.click();
    await page.getByRole("option", { name: "Current draft" }).click();
    await expect(page).toHaveURL(/compare=draft/);
    await expect(picker).toHaveText(/Current draft/);
    await expect.poll(() => changedFields(page)).toEqual(["Details"]);
    await expect(bar.getByText(/^1 of \d+ fields changed$/)).toBeVisible();
    await expect(bar.getByText("Change 1 of 1")).toBeVisible();
    await expectNoAxeViolations(page, { include: "main" });

    // A reload, or the address copied to a new tab, keeps the baseline.
    await page.reload();
    const reloaded = page.getByRole("region", { name: "Comparison" });
    await expect(reloaded).toBeVisible({ timeout: 30_000 });
    await expect(
      reloaded.getByRole("combobox", { name: "Compared with" })
    ).toHaveText(/Current draft/);
    await expect.poll(() => changedFields(page)).toEqual(["Details"]);
  });
});

/**
 * A note published once (version 1), then saved twice with the status
 * "draft": a note keeps no pending changes, so the first of those withdraws
 * it. Version 2 changes the summary; version 3, the current draft, the
 * group's subtitle.
 */
async function notePublishedThenDrafted(page: Page): Promise<string> {
  const stamp = Date.now();
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Baseline note ${stamp}`,
      summary: "as published",
      details: { subtitle: "published subtitle", byline: "Ana" },
      status: "published",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };
  for (const data of [
    { summary: "first draft" },
    {
      summary: "first draft",
      details: { subtitle: "drafted subtitle", byline: "Ana" },
    },
  ]) {
    const saved = await page.request.patch(`${ENTRIES}/${item.id}`, {
      data: { ...data, status: "draft", _overwrite: true },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  return item.id;
}
