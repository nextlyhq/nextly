/**
 * Escape on the canvas goes up a level while the page's recovery offer is
 * open.
 *
 * Changes from a last visit that were stored but never saved open the page
 * with the offer by Save already open, leaving the focus where it was so the
 * author can keep working on the page. The offer is a popover in the editor's
 * document, and a key pressed on the canvas arrives in the canvas frame's
 * document, so the offer never hears it: the editor has to answer it. It used
 * to stand down for any open dialog, the popover among them, and the press did
 * nothing at all.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 */
import { expect } from "@playwright/test";

import {
  block,
  clickBlock,
  OPEN_BUILDER_ACTION,
  openEditorWith,
  PAGE_BUILDER_CARD,
  selection,
} from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.homepage] });

function text(id: string, words: string) {
  return { id, type: "core/text", version: 1, props: { text: words } };
}

/** A Section holding the block kept and the block the last visit deleted. */
const NODES = [
  {
    id: "offer-band",
    type: "core/section",
    version: 1,
    props: { as: "section", contained: true },
    slots: {
      children: [
        text("offer-kept", "Kept from the last visit"),
        text("offer-gone", "Deleted on the last visit"),
      ],
    },
  },
];

const LAST_VISIT = "Changes from your last visit aren't saved yet.";

test("Escape on the canvas selects the block's Section while the last visit's changes are on offer", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditorWith(page, NODES, "offer-kept");

  const offer = page.getByRole("dialog").filter({ hasText: LAST_VISIT });
  try {
    // A change left unsaved, stored as the author's recovery point.
    // The stored response, not the request: a navigation while the write
    // is on its way could cancel it, and the reopened page would offer
    // nothing.
    const recorded = page.waitForResponse(
      response =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname.endsWith("/autosave") &&
        response.ok(),
      { timeout: 60_000 }
    );
    await clickBlock(page, "offer-gone");
    await page.keyboard.press("Delete");
    await expect(await block(page, "offer-gone")).toHaveCount(0);
    await recorded;

    // The page opened again offers it, open by Save as the page arrives.
    await gotoAdmin(page, "/singles/homepage");
    await page
      .locator(PAGE_BUILDER_CARD)
      .getByRole("link", { name: OPEN_BUILDER_ACTION })
      .click();
    await expect(await block(page, "offer-kept")).toBeVisible({
      timeout: 30_000,
    });
    await expect(offer).toBeVisible();

    await clickBlock(page, "offer-kept");
    await expect.poll(() => selection(page)).toEqual(["offer-kept"]);
    // Still open as Escape is pressed: the case under test, not a page
    // whose offer has gone.
    await expect(offer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => selection(page)).toEqual(["offer-band"]);
  } finally {
    // Answered whatever happened above, so no later spec on the Homepage
    // opens to this offer: Save opens it where it has closed, and a Save
    // pressed before the page was reopened stores the change instead,
    // which leaves no recovery point either.
    const save = page.locator('[data-topbar="end"] [data-action="save"]');
    if (!(await offer.isVisible()) && (await save.isVisible())) {
      await save.click();
    }
    if (await offer.isVisible()) {
      await offer.getByRole("button", { name: "Discard" }).click();
      await expect(offer).toHaveCount(0);
    }
  }
});
