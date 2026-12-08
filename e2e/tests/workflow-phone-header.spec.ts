/**
 * The editor on a phone, 390 px wide, in each state a review puts a note in:
 * drafting, sent back with changes requested, in review (Approve with Request
 * changes), approved (Publish), Publish held for a publisher, and the moment
 * after a save while the review is read again. In every one the main action
 * sits in the bar at the editor's foot, not in the top bar: at the screen's
 * bottom edge, each of its controls at least 44 by 44 px and apart from the
 * others, Request changes… a button beside Approve, the form's end scrolling
 * clear of it, a toast rising above it rather than covering it, and the bar
 * held to WCAG 2.2 AA. The top bar keeps the way back,
 * History and ⋯, no two laid over each other. Wider, there is no bar: the main
 * action is in the top bar and the way back keeps its words.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { expectNoAxeViolations } from "./support/axe";
import {
  chooseFromMainMenu,
  phoneActionBar,
  SAVE_NAME,
} from "./support/document-bar";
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

/** Each visible control of `area`, by name, with its box. */
async function controlBoxes(
  area: Locator
): Promise<{ name: string; x: number; y: number; w: number; h: number }[]> {
  const drawn = [];
  for (const control of await area.locator("button:visible, a:visible").all()) {
    const box = await control.boundingBox();
    if (box === null) continue;
    const name =
      (await control.getAttribute("aria-label")) ??
      ((await control.textContent()) ?? "").trim();
    drawn.push({ name, x: box.x, y: box.y, w: box.width, h: box.height });
  }
  return drawn;
}

/**
 * The main action is in the bar at the editor's foot, and only there: the bar
 * at the screen's bottom edge, its controls 44 px targets apart from one
 * another, and the form's end above the bar once scrolled to it.
 */
async function expectMainActionInPhoneBar(page: Page): Promise<void> {
  const bar = phoneActionBar(page);
  await expect(bar).toBeVisible();
  await expect(bar.locator('[data-primary="true"]')).toBeVisible();
  await expect(topBar(page).locator('[data-primary="true"]')).toHaveCount(0);

  const drawn = await controlBoxes(bar);
  expect(drawn.length, "the bar draws its controls").toBeGreaterThan(0);
  const small = drawn
    .filter(each => each.w < 44 || each.h < 44)
    .map(each => `${each.name} ${Math.round(each.w)}×${Math.round(each.h)}`);
  expect(small, "phone bar controls under 44 by 44 px").toEqual([]);
  const overlaps: string[] = [];
  for (const [index, a] of drawn.entries()) {
    for (const b of drawn.slice(index + 1)) {
      const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      // A split button's halves share an edge, which is not an overlap.
      if (across > 1 && down > 1) overlaps.push(`${a.name} over ${b.name}`);
    }
  }
  expect(overlaps, "phone bar controls laid over one another").toEqual([]);
  for (const each of drawn) {
    expect(each.x, `${each.name} starts on screen`).toBeGreaterThanOrEqual(0);
    expect(each.x + each.w, `${each.name} ends on screen`).toBeLessThanOrEqual(
      PHONE.width
    );
  }

  // Scrolled to the editor's end, nothing of the form is drawn under the bar,
  // and the bar sits on the screen's bottom edge.
  const { gap, bottom } = await bar.evaluate(element => {
    for (
      let node: HTMLElement | null = element.parentElement;
      node !== null;
      node = node.parentElement
    ) {
      if (node.scrollHeight > node.clientHeight)
        node.scrollTop = node.scrollHeight;
    }
    window.scrollTo(0, document.documentElement.scrollHeight);
    const before = element.previousElementSibling;
    const barBox = element.getBoundingClientRect();
    return {
      gap:
        before === null
          ? 0
          : barBox.top - before.getBoundingClientRect().bottom,
      bottom: barBox.bottom,
    };
  });
  expect(gap, "the form ends above the bar").toBeGreaterThanOrEqual(-1);
  expect(Math.abs(bottom - PHONE.height)).toBeLessThanOrEqual(1);
  await expectNoAxeViolations(page, { include: "[data-phone-action-bar]" });
}

/** The toast on screen ends above the phone bar, which stays clear to press. */
async function expectToastAboveTheBar(page: Page): Promise<void> {
  const toast = page.locator("[data-sonner-toast]").first();
  await expect(toast).toBeVisible();
  // Settled where it lands: it slides in from below.
  await expect
    .poll(
      async () => {
        const toastBox = await toast.boundingBox();
        const barBox = await phoneActionBar(page).boundingBox();
        if (toastBox === null || barBox === null) return Number.NaN;
        return Math.round(barBox.y - (toastBox.y + toastBox.height));
      },
      { message: "the gap between the toast's foot and the bar's top" }
    )
    .toBeGreaterThanOrEqual(0);
}

test("the editor on a phone keeps its main action in a bar at its foot in each review state", async ({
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
    await expectMainActionInPhoneBar(page);
    // The step's toast rises above the bar rather than covering its controls
    // (WCAG 2.4.11, Focus Not Obscured).
    await leading(page).click();
    await expectToastAboveTheBar(page);
    await leaveNote({ page }, page, drafting);

    // Sent back with changes requested: Submit for review leads again.
    const asked = await reviewedNote(page, `phone asked ${stamp}`);
    await step(page, asked, "submit");
    await step(page, asked, "requestChanges", "Shorten the intro.");
    await openNote(page, asked);
    await expect(leading(page)).toHaveText("Submit for review");
    await expectTopBarControlsApart(page);
    await expectMainActionInPhoneBar(page);

    // In review: Approve leads, and Request changes has a place too.
    const inReview = await reviewedNote(page, `phone review ${stamp}`);
    await step(page, inReview, "submit");
    await openNote(page, inReview);
    await expect(leading(page)).toHaveText("Approve");
    await expectTopBarControlsApart(page);
    await expectMainActionInPhoneBar(page);
    // The bar has room for Request changes… as a button beside Approve,
    // before it in the Tab order as on screen.
    const bar = phoneActionBar(page);
    await expect(
      bar.locator('[data-action="review-step:requestChanges"]')
    ).toBeVisible();
    await stepControl(page, "requestChanges").focus();
    await page.keyboard.press("Tab");
    await expect(stepControl(page, "approve")).toBeFocused();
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
    await expectMainActionInPhoneBar(page);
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
    await expectMainActionInPhoneBar(publisher.page);
    await leaveNote(publisher, page, inReview);

    // Wider, the way back keeps its words and Request changes… its button.
    for (const width of [1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await openNote(page, inReview);
      await expect(
        topBar(page).getByText("Reviewed notes", { exact: true })
      ).toBeVisible();
      await expect(stepControl(page, "requestChanges")).toBeVisible();
      // No bar at the foot: the main action is in the top bar.
      await expect(phoneActionBar(page)).toHaveCount(0);
      await expect(topBar(page).locator('[data-primary="true"]')).toBeVisible();
      await expectTopBarControlsApart(page);
      await leaveNote({ page }, page, inReview);
    }
  } finally {
    for (const person of people) await person.close();
  }
});
