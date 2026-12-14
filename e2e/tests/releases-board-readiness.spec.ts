/**
 * Each Releases Board tile says whether its release is ready, in the list
 * row's words, in a real browser against the server's own checks.
 *
 * Two drafts, written last so they lead the Draft column (the newest draft
 * leads it): one whose post is complete, and one whose post has lost its
 * required title, which the server's checks report as a document to fix.
 * Each tile keeps its time, its document count and its owner, and adds one
 * readiness line, the same words the release's row in the list says.
 *
 * Why a stopped release stopped is held by the component tests: a stopped
 * release this run makes cannot be made to show among Needs attention's
 * first tiles, which list every earlier stopped release first.
 *
 * @module e2e/tests/releases-board-readiness.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { emptyPostTitle } from "./support/release-states";
import { post, release } from "./support/releases-api";
import { LOCK } from "./support/locks";

// Reads the Draft column as a whole, so it takes the lock the specs that
// read releases as a whole take.
test.describe.configure({ lock: [LOCK.releases] });

/** A Board column, by the state it is named for. */
const column = (page: Page, label: string): Locator =>
  page.getByRole("region", { name: label, exact: true });

/** Switch the page to one of its views. */
async function showView(page: Page, view: "list" | "board"): Promise<void> {
  await page.getByRole("button", { name: view, exact: true }).click();
  await expect(
    page.getByRole("button", { name: view, exact: true })
  ).toHaveAttribute("aria-pressed", "true");
}

/**
 * The tile of `title` in the Draft column. Another spec may write a draft
 * after this one, and the Board reads its columns again only once a minute,
 * so a tile not yet shown after a few seconds is looked for again on a
 * reloaded Board rather than waited on.
 */
async function draftTile(page: Page, title: string): Promise<Locator> {
  const tile = column(page, "Draft").getByRole("link", { name: title });
  let missingSince: number | undefined;
  await expect
    .poll(
      async () => {
        if (await tile.count()) return true;
        if (missingSince === undefined) missingSince = Date.now();
        if (Date.now() - missingSince > 5_000) {
          await page.reload();
          await showView(page, "board");
          missingSince = undefined;
        }
        return false;
      },
      { timeout: 30_000 }
    )
    .toBe(true);
  return tile;
}

test("each board tile says whether its release is ready, in the row's words", async ({
  page,
}) => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const readyTitle = `Board ready ${stamp}`;
  const fixTitle = `Board needs a fix ${stamp}`;

  const readyPost = await post(page, `${stamp}-ready`);
  const brokenPost = await post(page, `${stamp}-broken`);
  const restoreTitle = await emptyPostTitle(page, brokenPost);
  try {
    await release(page, readyTitle, readyPost);
    await release(page, fixTitle, brokenPost);

    await gotoAdmin(page, "/releases");
    await showView(page, "board");

    const ready = await draftTile(page, readyTitle);
    // The screen's tile: the time, the document count and the owner.
    await expect(ready).toContainText("Created");
    await expect(ready).toContainText("1 document · You");
    // And one readiness line, in words.
    await expect(ready).toContainText("Ready");

    const fix = await draftTile(page, fixTitle);
    await expect(fix).toContainText("1 document · You");
    await expect(fix).toContainText("1 needs a fix");

    // The same words the release's row in the list says.
    await showView(page, "list");
    await page.getByRole("tab", { name: /^Drafts/ }).click();
    await page.getByPlaceholder("Search by title or description").fill(stamp);
    const rowOf = (title: string) =>
      page.getByRole("table").locator("tbody tr", { hasText: title });
    await expect(rowOf(fixTitle)).toContainText("1 needs a fix");
    await expect(rowOf(readyTitle)).toContainText("Ready");

    // Readiness is words, never colour alone, and the Board as a whole is
    // checked once its tiles have answered.
    await showView(page, "board");
    await expect(await draftTile(page, fixTitle)).toContainText(
      "1 needs a fix"
    );
    await expectNoAxeViolations(page);

    // A tile is a link a keyboard reaches, showing where focus is.
    await (await draftTile(page, readyTitle)).focus();
    await expect(await draftTile(page, readyTitle)).toBeFocused();
  } finally {
    restoreTitle();
  }
});
