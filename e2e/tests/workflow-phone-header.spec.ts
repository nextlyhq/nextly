/**
 * The editor's top bar on a phone, 390 px wide, in each state a review puts a
 * note in: drafting, sent back with changes requested, in review (Approve with
 * Request changes), approved (Publish), Publish held for a publisher, and the
 * moment after a save while the review is read again. In every one, no two of
 * the bar's controls are laid over each other and each is at least 24 by
 * 24 px, the main action keeps the bar's right-hand corner beside ⋯, and the
 * actions it has no room for are rows of the main button's menu, reached by
 * keyboard. Wider, the way back keeps its words.
 */
import { expect, type Page } from "@playwright/test";

import { chooseFromMainMenu, SAVE_NAME } from "./support/document-bar";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import {
  expectStage,
  expectTopBarControlsApart,
  leaveNote,
  leading,
  openNote,
  resetReviewSettings,
  reviewedNote,
  signInAs,
  step,
  stepControl,
  topBar,
  type SignedInPerson,
} from "./support/workflow";

// Its people hold the review workflow's steps, which every note's "waiting for" names.
test.describe.configure({ lock: [LOCK.reviewWorkflow] });

const PHONE = { width: 390, height: 844 };

/** The main action sits at the bar's right, with only ⋯ after it. */
async function expectMainActionInItsCorner(page: Page): Promise<void> {
  const main = await leading(page).boundingBox();
  const more = await topBar(page)
    .getByRole("button", { name: "More actions" })
    .boundingBox();
  expect(main, "the main action is drawn").not.toBeNull();
  expect(more, "⋯ is drawn").not.toBeNull();
  // Its split arrow and ⋯ are all that come after it.
  expect(more!.x).toBeGreaterThan(main!.x + main!.width);
  expect(PHONE.width - (more!.x + more!.width)).toBeLessThan(24);
}

test("the editor's top bar on a phone keeps every control apart in each review state", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  await resetReviewSettings(page);
  const people: SignedInPerson[] = [];
  try {
    await page.setViewportSize(PHONE);
    const stamp = Date.now().toString(36);

    // Drafting: Submit for review leads.
    const drafting = await reviewedNote(page, `phone drafting ${stamp}`);
    await openNote(page, drafting);
    await expect(leading(page)).toHaveText("Submit for review");
    await expectTopBarControlsApart(page);
    await expectMainActionInItsCorner(page);

    // Sent back with changes requested: Submit for review leads again.
    const asked = await reviewedNote(page, `phone asked ${stamp}`);
    await step(page, asked, "submit");
    await step(page, asked, "requestChanges", "Shorten the intro.");
    await openNote(page, asked);
    await expect(leading(page)).toHaveText("Submit for review");
    await expectTopBarControlsApart(page);
    await expectMainActionInItsCorner(page);

    // In review: Approve leads, and Request changes has a place too.
    const inReview = await reviewedNote(page, `phone review ${stamp}`);
    await step(page, inReview, "submit");
    await openNote(page, inReview);
    await expect(leading(page)).toHaveText("Approve");
    await expectTopBarControlsApart(page);
    await expectMainActionInItsCorner(page);
    // Request changes… is the first row of Approve's menu, reached by keyboard.
    await topBar(page)
      .getByRole("button", { name: "More ways to publish" })
      .focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menuitem", { name: "Request changes…" })
    ).toBeFocused();
    await page.keyboard.press("Escape");
    // Right after a save, while the review is read again: still apart.
    await page.route("**/workflows/review-state**", () => {
      // Never answered: the note is left after the check.
    });
    await page
      .getByRole("textbox", { name: "Summary" })
      .fill(`Changed in review, ${stamp}.`);
    await chooseFromMainMenu(page, SAVE_NAME);
    await expect(stepControl(page, "approve")).toHaveAttribute(
      "aria-busy",
      "true"
    );
    await expectTopBarControlsApart(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await leaveNote({ page }, page, inReview);

    // Approved: Publish leads.
    const approved = await reviewedNote(page, `phone approved ${stamp}`);
    await step(page, approved, "submit");
    await step(page, approved, "approve");
    await expectStage(page, approved, "approved");
    await openNote(page, approved);
    await expect(leading(page)).toHaveText("Publish");
    await expectTopBarControlsApart(page);
    await expectMainActionInItsCorner(page);
    await leaveNote({ page }, page, approved);

    // A publisher on a note in review: Publish held.
    const publisher = await signInAs(
      browser,
      page.request,
      baseURL ?? "",
      "publisher"
    );
    people.push(publisher);
    await publisher.page.setViewportSize(PHONE);
    await openNote(publisher.page, inReview);
    await expect(leading(publisher.page)).toHaveAttribute("data-held", "");
    await expectTopBarControlsApart(publisher.page);
    await expectMainActionInItsCorner(publisher.page);
    await leaveNote(publisher, page, inReview);

    // Wider, the way back keeps its words and Request changes… its button.
    for (const width of [1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await openNote(page, inReview);
      await expect(
        topBar(page).getByText("Reviewed notes", { exact: true })
      ).toBeVisible();
      await expect(stepControl(page, "requestChanges")).toBeVisible();
      await expectTopBarControlsApart(page);
      await leaveNote({ page }, page, inReview);
    }
  } finally {
    for (const person of people) await person.close();
  }
});
