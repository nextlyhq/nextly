/**
 * History in the page editor, in a browser: the page's saved versions listed
 * from the top bar, an older one drawn read-only in place of the canvas,
 * compared with the current one in a wide view, left with Back to current
 * draft, and restored as the draft. After the restore the editor shows the
 * restored content as the draft, the draft it replaced is a version in the
 * list ("Before restore"), and the live page still serves what was published.
 * A Single that opens in the page editor offers the same History, and its
 * restore keeps the same promises.
 *
 * The page and its versions are written through the API, so what the test
 * watches is History, not the editor's own saves.
 *
 * @module tests/page-editor-history.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { pageDetails } from "./support/settings-doors";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const STAMP = `${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`;

/** A stored page holding one heading. */
function content(text: string) {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "lead",
        type: "core/heading",
        version: 1,
        props: { text, level: "h2" },
      },
    ],
  };
}

/**
 * A page published with "Live heading", then saved twice as a draft: "Draft
 * one", then "Draft two", the draft the editor opens on. `name` keeps each
 * test's page, and its address, its own.
 */
async function pageWithDrafts(page: Page, name: string): Promise<string> {
  await gotoAdmin(page, "/");
  const made = await page.request.post(ENTRIES, {
    data: {
      title: `History page ${name} ${STAMP}`,
      slug: `history-page-${name}-${STAMP}`,
      status: "published",
      content: content("Live heading"),
    },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const id = ((await made.json()) as { item: { id: string } }).item.id;
  for (const text of ["Draft one", "Draft two"]) {
    const saved = await page.request.patch(`${ENTRIES}/${id}`, {
      data: { content: content(text), _overwrite: true },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  return id;
}

/** The heading's text in a stored page, as a read of the entry gives it. */
async function storedHeading(
  page: Page,
  id: string,
  draft: boolean
): Promise<string | undefined> {
  const read = await page.request.get(
    `${ENTRIES}/${id}${draft ? "?draft=true" : ""}`
  );
  expect(read.ok(), await read.text()).toBe(true);
  const body = (await read.json()) as {
    item?: { content?: { nodes?: { props?: { text?: string } }[] } };
    content?: { nodes?: { props?: { text?: string } }[] };
  };
  const stored = body.item?.content ?? body.content;
  return stored?.nodes?.[0]?.props?.text;
}

/** The canvas's page, drawn in its own frame. */
const canvas = (page: Page): Locator => canvasFrame(page).locator("body");

const strip = (page: Page): Locator =>
  page.getByRole("region", { name: "Version on screen" });

/** The list's rows, and the row of version `versionNo`. */
function rows(page: Page): Locator {
  return page
    .locator("[data-history-panel]")
    .getByRole("button", { name: /Version \d+/ });
}

const row = (page: Page, versionNo: number): Locator =>
  page
    .locator("[data-history-panel]")
    .getByRole("button", { name: new RegExp(`Version ${versionNo}\\b`) })
    .first();

test.describe("History in the page editor", () => {
  test("views, compares and restores a version as the draft, keeping the live page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await pageWithDrafts(page, "view");
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(canvas(page).getByText("Draft two")).toBeVisible({
      timeout: 60_000,
    });

    // History, from the top bar, lists the saved versions in the right panel.
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).searchParams.get("history")).toBe("1");

    // The version holding "Draft one": the second save, after the
    // published first.
    await row(page, 2).click();
    await expect(strip(page)).toContainText("Viewing the version");
    await expect(strip(page)).toContainText("You can't edit it.");
    const version = page.getByTestId("page-history-version");
    await expect(version.getByText("Draft one")).toBeVisible({
      timeout: 30_000,
    });

    // Compare with current: a wide view of what changed, over the editor.
    await strip(page)
      .getByRole("button", { name: "Compare with current" })
      .click();
    const compare = page.getByTestId("version-compare-dialog");
    await expect(compare).toBeVisible();
    await expect(
      compare.getByRole("heading", { name: "What changed" })
    ).toBeVisible();
    // Closed: out of sight, the editor on screen again under it.
    await page.keyboard.press("Escape");
    await expect(compare).toBeHidden();

    // Back to current draft: the page as it was left.
    await strip(page)
      .getByRole("button", { name: "Back to current draft" })
      .click();
    await expect(strip(page)).toHaveCount(0);
    await expect(canvas(page).getByText("Draft two")).toBeVisible();

    // Restore as draft, asked first.
    await row(page, 2).click();
    await expect(version.getByText("Draft one")).toBeVisible({
      timeout: 30_000,
    });
    await strip(page).getByRole("button", { name: "Restore as draft" }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("Before restore");
    await expect(ask).toContainText("Nothing is published");
    await ask.getByRole("button", { name: "Restore as draft" }).click();

    // The editor shows the restored content as the draft.
    await expect(page.getByText(/Restored as draft from/).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(canvas(page).getByText("Draft one")).toBeVisible({
      timeout: 30_000,
    });
    await expect(canvas(page).getByText("Draft two")).toHaveCount(0);

    // The draft it replaced is a version in the list.
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(
      page.locator("[data-history-panel]").getByText("Before restore").first()
    ).toBeVisible({ timeout: 30_000 });

    // Stored: the restored content is the draft, and the live page is as it
    // was published.
    await expect.poll(() => storedHeading(page, id, true)).toBe("Draft one");
    expect(await storedHeading(page, id, false)).toBe("Live heading");
  });

  test("asks about unsaved work, and Save and restore keeps it as Before restore", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await pageWithDrafts(page, "unsaved");
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(canvas(page).getByText("Draft two")).toBeVisible({
      timeout: 60_000,
    });

    // An unsaved change, made in Details.
    await page
      .getByRole("group", { name: "View" })
      .getByRole("button", { name: "Details" })
      .click();
    const unsaved = `Typed, not saved ${STAMP}`;
    await pageDetails(page)
      .getByRole("textbox", { name: "Summary" })
      .fill(unsaved);
    await page
      .getByRole("group", { name: "View" })
      .getByRole("button", { name: "Page" })
      .click();

    await page.getByRole("button", { name: "History", exact: true }).click();
    await row(page, 2).click();
    await expect(
      page.getByTestId("page-history-version").getByText("Draft one")
    ).toBeVisible({ timeout: 30_000 });
    await strip(page).getByRole("button", { name: "Restore as draft" }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText(
      "You have unsaved changes. Save them as a draft first?"
    );
    await ask.getByRole("button", { name: "Save and restore" }).click();

    await expect(canvas(page).getByText("Draft one")).toBeVisible({
      timeout: 30_000,
    });
    // The unsaved change was saved first, and is what "Before restore" keeps.
    await expect
      .poll(async () => {
        const list = await page.request.get(`${ENTRIES}/${id}/versions`);
        const items = (
          (await list.json()) as {
            items: { versionNo: number; label: string | null }[];
          }
        ).items;
        const kept = items.find(item => item.label === "Before restore");
        if (kept === undefined) return undefined;
        const read = await page.request.get(
          `${ENTRIES}/${id}/versions/${kept.versionNo}`
        );
        const body = (await read.json()) as {
          item?: { snapshot?: { summary?: string } };
          snapshot?: { summary?: string };
        };
        return (body.item?.snapshot ?? body.snapshot)?.summary;
      })
      .toBe(unsaved);
    expect(await storedHeading(page, id, false)).toBe("Live heading");
  });

  test("offers a Single's page editor the same History, and restores a version as its draft", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // The e2e fixture's Single that opens in the page editor and keeps
    // drafts: published once, then two drafts over it.
    const single = "/admin/api/singles/drafted-landing";
    const live = `Live single ${STAMP}`;
    const first = `Single draft one ${STAMP}`;
    const second = `Single draft two ${STAMP}`;
    await gotoAdmin(page, "/");
    const published = await page.request.patch(single, {
      data: {
        title: "Drafted landing",
        layout: content(live),
        status: "published",
        _overwrite: true,
      },
    });
    expect(published.ok(), await published.text()).toBe(true);
    for (const text of [first, second]) {
      const saved = await page.request.patch(single, {
        data: { layout: content(text), _overwrite: true },
      });
      expect(saved.ok(), await saved.text()).toBe(true);
    }
    const layoutHeading = async (draft: boolean) => {
      const read = await page.request.get(
        `${single}${draft ? "?draft=true" : ""}`
      );
      expect(read.ok(), await read.text()).toBe(true);
      const body = (await read.json()) as {
        item?: { layout?: { nodes?: { props?: { text?: string } }[] } };
        layout?: { nodes?: { props?: { text?: string } }[] };
      };
      return (body.item?.layout ?? body.layout)?.nodes?.[0]?.props?.text;
    };

    await gotoAdmin(page, "/singles/drafted-landing/builder?field=layout");
    await expect(canvas(page).getByText(second)).toBeVisible({
      timeout: 60_000,
    });

    // History, from the top bar, as on a page.
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).searchParams.get("history")).toBe("1");

    // The version before the newest holds the first draft.
    await rows(page).nth(1).click();
    await expect(strip(page)).toContainText("You can't edit it.");
    const version = page.getByTestId("page-history-version");
    await expect(version.getByText(first)).toBeVisible({ timeout: 30_000 });

    await strip(page).getByRole("button", { name: "Restore as draft" }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("Before restore");
    await ask.getByRole("button", { name: "Restore as draft" }).click();

    // The editor shows the restored content as the draft...
    await expect(canvas(page).getByText(first)).toBeVisible({
      timeout: 30_000,
    });
    await expect(canvas(page).getByText(second)).toHaveCount(0);
    // ...the draft it replaced is a version in the list...
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(
      page.locator("[data-history-panel]").getByText("Before restore").first()
    ).toBeVisible({ timeout: 30_000 });
    // ...and the published read is still what was published.
    await expect.poll(() => layoutHeading(true)).toBe(first);
    expect(await layoutHeading(false)).toBe(live);
  });
});
