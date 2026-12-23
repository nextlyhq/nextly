/**
 * Restoring a version puts its values back into the editor, and stores
 * nothing until the person saves.
 *
 * A published note is saved twice through the API, every field changed. The
 * person opens its first version, chooses "Restore…", keeps two of the fields
 * chosen, and restores them: the editor holds them as unsaved edits, and Undo
 * puts the current values back. Restored again and saved, the save records
 * where the two values came from, and the note is still published.
 *
 * Beside the document, the History panel stays open after a restore, with
 * "2 fields restored from <version>. Not saved yet." and Undo at its foot, in
 * a live region, and each restored field says "Restored from <version> · not
 * saved" by its label until it is saved, undone or edited.
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { saveFromBar } from "./support/document-bar";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/history-notes/entries";

/** A published note, then every field changed: versions 1 and 2. */
async function noteSavedTwice(page: Page): Promise<string> {
  const stamp = Date.now();
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Restore note ${stamp}`,
      summary: "first summary",
      details: { subtitle: "first subtitle", byline: "Ana" },
      status: "published",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };
  const updated = await page.request.patch(`${ENTRIES}/${item.id}`, {
    data: {
      title: `Restore note ${stamp} again`,
      summary: "second summary",
      details: { subtitle: "second subtitle", byline: "Bo" },
      status: "published",
      _overwrite: true,
    },
  });
  expect(updated.ok(), await updated.text()).toBe(true);
  return item.id;
}

/** Open History on the note and show its first version. */
async function showFirstVersion(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/history-notes/${id}?history=1`);
  const first = page.getByRole("button", { name: /Version 1\b/ });
  await expect(first).toBeVisible({ timeout: 30_000 });
  await first.click();
  await expect(page.getByRole("region", { name: "Comparison" })).toBeVisible({
    timeout: 30_000,
  });
}

/** Choose "Restore…", keep two fields chosen, and restore them. */
async function restoreTwo(
  page: Page,
  { checkAccess = false, leave = "Details" } = {}
): Promise<void> {
  // In the admin's top bar, where an open document draws its controls.
  await page
    .getByRole("banner")
    .getByRole("button", { name: "Restore…" })
    .click();
  const dialog = page.getByRole("alertdialog");
  // Named by its time, as it has no name; its number secondary.
  await expect(
    dialog.getByRole("heading", { name: /^Restore from .+\?$/ })
  ).toBeVisible();
  await expect(dialog.getByRole("heading", { name: /version/i })).toHaveCount(
    0
  );
  await expect(dialog.getByText("Version 1", { exact: true })).toBeVisible();
  if (checkAccess) {
    await expectNoAxeViolations(page, { include: '[role="alertdialog"]' });
  }
  await dialog.getByRole("checkbox", { name: leave }).click();
  await dialog.getByRole("button", { name: "Restore 2 fields" }).click();
}

const summaryBox = (page: Page) =>
  page.getByRole("textbox", { name: "Summary", exact: true });

/** The restore's notice, at the History panel's foot. */
const panelNotice = (page: Page) =>
  page.locator("[data-history-panel] [data-restore-notice]");

/** A restored field's mark, beside its label. */
const markOf = (page: Page, field: string) =>
  page
    .locator(`[data-restored-field="${field}"]`)
    .getByText(/^Restored from .+ · not saved$/);

test.describe("restoring a version into the editor", () => {
  test("puts two fields back as unsaved edits, undoes, and records their source on save", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await noteSavedTwice(page);
    await showFirstVersion(page, id);
    // The history panel, as an assistive technology reads it, checked before
    // the restore: a scan between the restore and its undo outlasts the
    // editor's 2-second recovery point, which would then hold the restored
    // values for the reload further down to bring back.
    await expectNoAxeViolations(page, { include: "[data-history-panel]" });

    await restoreTwo(page, { checkAccess: true });
    // The panel stays open, its notice at its foot, in a live region.
    const notice = panelNotice(page);
    await expect(notice).toHaveText(
      /^2 fields restored from .+\. Not saved yet\.\s*Undo/
    );
    await expect(notice).toHaveAttribute("aria-live", "polite");
    await expect(summaryBox(page)).toHaveValue("first summary");

    // Undo puts the current values back, and says so where it was said.
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(summaryBox(page)).toHaveValue("second summary");
    await expect(notice).toHaveText(
      /^Restore undone\. Your earlier values are back\./
    );

    // Restored again, then saved: the person's own write. A note keeps drafts
    // (a working draft is held per language, so its localized SEO field group
    // no longer rules one out), so its Save, named "Save", lands in the
    // working draft rather than in front of readers.
    await showFirstVersion(page, id);
    await restoreTwo(page);
    await expect(summaryBox(page)).toHaveValue("first summary");
    const saved = page.waitForResponse(
      response =>
        response.url().includes(`/entries/${id}`) &&
        response.request().method() === "PATCH"
    );
    await saveFromBar(page, /^Save$/);
    expect((await saved).ok()).toBe(true);

    // The save records where the two values came from.
    const history = await page.request.get(`${ENTRIES}/${id}/versions`);
    expect(history.ok(), await history.text()).toBe(true);
    const { items } = (await history.json()) as {
      items: { versionNo: number; fieldSources?: Record<string, number> }[];
    };
    expect(items[0]?.fieldSources).toEqual({ title: 1, summary: 1 });

    // The working draft holds the restored values, and the note stays
    // published as it was: the save neither unpublished it nor reached what
    // readers see. A read answers with the document itself; `?draft=true`
    // reads the working draft in place of the live row.
    const held = await page.request.get(`${ENTRIES}/${id}?draft=true`);
    expect(held.ok(), await held.text()).toBe(true);
    expect(await held.json()).toMatchObject({ summary: "first summary" });
    const live = await page.request.get(`${ENTRIES}/${id}`);
    expect(live.ok(), await live.text()).toBe(true);
    expect(await live.json()).toMatchObject({
      status: "published",
      summary: "second summary",
    });
  });

  test("marks the restored fields and keeps the panel open, until they are undone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await noteSavedTwice(page);
    await showFirstVersion(page, id);

    // The summary and the details, the two fields drawn with labels.
    await restoreTwo(page, { leave: "Title" });

    // Both marked beside their labels, with the version's time.
    await expect(markOf(page, "summary")).toBeVisible();
    await expect(markOf(page, "details")).toBeVisible();
    const notice = panelNotice(page);
    await expect(page.locator("[data-history-panel]")).toBeVisible();
    await expect(notice).toHaveText(
      /^2 fields restored from .+\. Not saved yet\./
    );
    // The mark and the notice name the version the same way.
    const said = (await markOf(page, "summary").textContent()) ?? "";
    const version = said
      .replace(/^Restored from /, "")
      .replace(/ · not saved$/, "");
    await expect(notice).toContainText(`from ${version}. Not saved yet.`);
    await expectNoAxeViolations(page);

    // Undone: neither mark is left, and the panel is still open.
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator("[data-restored-field]")).toHaveCount(0);
    await expect(page.locator("[data-history-panel]")).toBeVisible();

    // Restored again, then the summary edited: its mark goes, the other stays.
    await showFirstVersion(page, id);
    await restoreTwo(page, { leave: "Title" });
    await expect(markOf(page, "summary")).toBeVisible();
    await summaryBox(page).fill("typed over");
    await expect(markOf(page, "summary")).toHaveCount(0);
    await expect(markOf(page, "details")).toBeVisible();
  });
});
