/**
 * The comparison page, opened from a shared address.
 *
 * A note is published three times. A shared address opens its second version
 * against the one before it; the reader compares it with what is published
 * instead, switches to side by side, and each choice is written to the
 * address. "Restore…" hands the second version to the editor, which holds the
 * third: its restore list puts the second version's summary back as an
 * unsaved edit, and the save records where it came from. A note keeps no
 * pending changes, so the save is the live note's.
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { saveFromBar } from "./support/document-bar";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/history-notes/entries";

/** Versions 1, 2 and 3, each published; 3 is what readers see. */
async function notePublishedThrice(
  page: Page
): Promise<{ id: string; second: number }> {
  const stamp = Date.now();
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Compare note ${stamp}`,
      summary: "first",
      status: "published",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { item } = (await created.json()) as { item: { id: string } };
  for (const data of [
    { summary: "published again", status: "published" },
    { summary: "published a third time", status: "published" },
  ]) {
    const saved = await page.request.patch(`${ENTRIES}/${item.id}`, {
      data: { ...data, _overwrite: true },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  return { id: item.id, second: 2 };
}

test.describe("the comparison page", () => {
  test("opens a shared address, compares with what is published, switches the view and restores", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { id, second } = await notePublishedThrice(page);

    // A shared address: the second version against the one before it.
    await gotoAdmin(
      page,
      `/collections/history-notes/${id}/versions?from=previous&to=${second}`
    );
    const comparison = page.getByRole("region", { name: "Comparison" });
    await expect(comparison).toBeVisible({ timeout: 30_000 });

    // Compared with what is published instead: the address says so.
    await page
      .getByRole("combobox", { name: "Compare", exact: true })
      .selectOption("published");
    await expect(page).toHaveURL(/from=published/);
    await expect(
      comparison.getByText(/Compared with what is published \(version 3\)/)
    ).toBeVisible({ timeout: 30_000 });

    // Side by side, written to the address so a link opens it that way.
    await comparison.getByRole("radio", { name: "Side by side" }).click();
    await expect(page).toHaveURL(/view=side/);

    await expectNoAxeViolations(page);

    // Restored in the editor, from its restore list, then saved.
    // Named for the version it restores, as the page offers it.
    await page
      .getByRole("button", { name: `Restore version ${second}…` })
      .click();
    const dialog = page.getByRole("alertdialog");
    await expect(
      dialog.getByText(`Restore from version ${second}`)
    ).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("button", { name: /^Restore \d+ fields?$/ }).click();
    await expect(
      page.getByRole("textbox", { name: "Summary", exact: true })
    ).toHaveValue("published again");
    const saved = page.waitForResponse(
      response =>
        response.url().includes(`/entries/${id}`) &&
        response.request().method() === "PATCH"
    );
    // Saved as an author saves, from the bar: the restored summary is kept
    // as the note's draft, over the live note.
    await saveFromBar(page);
    expect((await saved).ok()).toBe(true);

    // The save records where the summary came from.
    const history = await page.request.get(`${ENTRIES}/${id}/versions`);
    const { items } = (await history.json()) as {
      items: { fieldSources?: Record<string, number> }[];
    };
    expect(items[0]?.fieldSources).toMatchObject({ summary: second });

    // Then published, which the bar's main button now leads with.
    const published = page.waitForResponse(
      response =>
        response.url().includes(`/entries/${id}`) &&
        ["PATCH", "POST"].includes(response.request().method())
    );
    await page
      .getByRole("banner")
      .getByRole("button", { name: "Publish changes", exact: true })
      .click();
    expect((await published).ok()).toBe(true);
    // The note stays published, now holding the restored summary.
    await expect
      .poll(
        async () =>
          (
            (await (await page.request.get(`${ENTRIES}/${id}`)).json()) as {
              summary?: string;
            }
          ).summary
      )
      .toBe("published again");
    const live = await page.request.get(`${ENTRIES}/${id}`);
    // A read answers with the document itself.
    expect(await live.json()).toMatchObject({
      status: "published",
      summary: "published again",
    });
  });

  test("opened with no versions named, compares what is published with the current draft", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // A post: posts keep pending changes, so a save that names no status is
    // held as a draft over the live post. Version 1 created, version 2
    // published, versions 3 and 4 drafts over it.
    const posts = "/admin/api/collections/posts/entries";
    const stamp = Date.now();
    const created = await page.request.post(posts, {
      data: {
        title: `Opening post ${stamp}`,
        slug: `opening-post-${stamp}`,
        excerpt: "first words",
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { item } = (await created.json()) as { item: { id: string } };
    for (const data of [
      { excerpt: "published words", status: "published" },
      { excerpt: "a draft over it" },
      { excerpt: "a second draft over it" },
    ]) {
      const saved = await page.request.patch(`${posts}/${item.id}`, {
        data: { ...data, _overwrite: true },
      });
      expect(saved.ok(), await saved.text()).toBe(true);
    }

    await gotoAdmin(page, `/collections/posts/${item.id}/versions`);
    const comparison = page.getByRole("region", { name: "Comparison" });
    await expect(comparison).toBeVisible({ timeout: 30_000 });
    // What is live against the current draft, not the last two drafts.
    await expect(
      comparison.getByText(/Compared with what is published \(version 2\)/)
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      comparison.getByText("Changes from Version 2 to Version 4.")
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
