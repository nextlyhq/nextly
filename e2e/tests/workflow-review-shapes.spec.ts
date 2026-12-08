/**
 * The entry list's Review column draws each note's stage as the editor's status line does: the
 * shape of its kind beside its words, read from the row's review state. A dashed ring while
 * still being written, a half-filled circle in review, a ticked disc once approved, a triangle
 * where changes were asked for, and a dashed square for a stage the workflow no longer has. The
 * note left in a removed stage says so in the editor too, by the same square, and in a note
 * above the form whose Submit for review takes it back into review. The column and the note
 * are held to WCAG 2.2 AA in light and dark.
 *
 * A removed stage is staged in the suite's own database (`support/removed-stage.mjs`), since no
 * request can leave a part in a stage the running workflow does not define.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Locator, type Page } from "@playwright/test";

import { leaveSharedPartInRemovedStage } from "../support/removed-stage.mjs";

import { gotoAdmin, type Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import {
  expectStage,
  openNote,
  resetReviewSettings,
  REVIEWED_NOTES,
  reviewedNote,
  sharedPartOf,
  statusLine,
  step,
} from "./support/workflow";

// Its stages' words are the workflow's labels, which Settings › Workflows changes.
test.describe.configure({ lock: [LOCK.reviewWorkflow] });

/** The suite's own database, never the one `pnpm dev:app` uses. */
const E2E_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../apps/playground/data/e2e.db"
);

/** A stage the review workflow does not have, as a deploy that removed it leaves a note in. */
const REMOVED = "factCheck";

/** A row drawn at this width (rows are drawn twice: table and narrow cards), by text in it. */
function visibleRow(page: Page, text: string): Locator {
  return page
    .locator("[data-row-id]")
    .filter({ hasText: text })
    .filter({ visible: true });
}

/** The list of reviewed notes in `theme`, narrowed by search to this run's notes. */
async function openList(page: Page, stamp: string, theme: Theme) {
  await gotoAdmin(page, `/collections/${REVIEWED_NOTES}`, theme);
  await page.locator("[data-entry-search-input]").fill(stamp);
}

test("the Review column draws each stage's kind as the editor does, a removed stage by its square", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await resetReviewSettings(page);
  const stamp = `shapes-${Date.now().toString(36)}`;

  // One note in each kind of stage, taken there by the file's own account, which holds every step.
  const notes = {
    drafting: await reviewedNote(page, `${stamp} drafting`),
    review: await reviewedNote(page, `${stamp} review`),
    approved: await reviewedNote(page, `${stamp} approved`),
    sentBack: await reviewedNote(page, `${stamp} sent-back`),
    removed: await reviewedNote(page, `${stamp} removed`),
  };
  for (const id of [
    notes.review,
    notes.approved,
    notes.sentBack,
    notes.removed,
  ]) {
    await step(page, id, "submit");
  }
  await step(page, notes.approved, "approve");
  await step(page, notes.sentBack, "requestChanges", "Shorten the intro.");
  expect(
    leaveSharedPartInRemovedStage(E2E_DB, {
      collection: REVIEWED_NOTES,
      id: notes.removed,
      stage: REMOVED,
    }),
    "the note's review state was written"
  ).toBe(1);
  // Read back as the server reads it: in the first stage, naming the removed one.
  const removedPart = await sharedPartOf(page, notes.removed);
  expect(removedPart.stage).toBe("drafting");
  expect(removedPart.removedStage?.name).toBe(REMOVED);

  const expected: [string, string, string][] = [
    ["drafting", "drafting", "Drafting"],
    ["review", "in-review", "In review"],
    ["approved", "approved", "Approved"],
    ["sent-back", "changes-requested", "Drafting"],
    ["removed", "removed", `${REMOVED} removed`],
  ];
  for (const theme of ["light", "dark"] as const) {
    await openList(page, stamp, theme);
    for (const [title, shape, words] of expected) {
      const row = visibleRow(page, `Workflow note ${stamp} ${title}`);
      await expect(row).toBeVisible({ timeout: 30_000 });
      const stage = row.locator("[data-stage-shape]");
      await expect(stage).toHaveAttribute("data-stage-shape", shape);
      await expect(stage).toHaveText(words);
      // The shape is for the eye; the words beside it are what is read.
      await expect(stage.locator("svg")).toHaveAttribute("aria-hidden", "true");
    }
    await expect(
      visibleRow(page, `Workflow note ${stamp} removed`)
    ).toContainText("Needs review again");
    await expectNoAxeViolations(page, { include: "[data-row-id]" });
    await expectScrollRingOnKeyboardFocus(page);
  }

  // The editor says the same of the removed stage, by the same square.
  await openNote(page, notes.removed);
  const line = statusLine(page);
  await expect(line).toHaveText(
    `Draft · Stage “${REMOVED}” no longer exists · treated as Drafting`
  );
  await expect(line.locator("[data-stage-shape]")).toHaveAttribute(
    "data-stage-shape",
    "removed"
  );
  // The Review section, in the Document panel: opened where this width floats it shut.
  const panel = page.getByRole("complementary", { name: "Document panel" });
  const show = page.getByRole("button", { name: "Show document panel" });
  await expect(show.or(panel)).toBeVisible();
  if (await show.isVisible()) await show.click();
  const review = panel.getByRole("region", { name: "Review" });
  await expect(review).toContainText(
    `Was in ${REMOVED}, which no longer exists`
  );
  await expect(review.locator("[data-stage-glyph]")).toHaveAttribute(
    "data-stage-glyph",
    "removed"
  );

  // Above the form, a note says what the removed stage means for the note,
  // with no date (nothing records when the workflow changed in code), and is
  // held to WCAG 2.2 AA in light and dark.
  for (const theme of ["light", "dark"] as const) {
    await openNote(page, notes.removed, theme);
    const note = removedStageNote(page);
    await expect(note).toBeVisible();
    await expect(note).toContainText(
      "This reviewed note is treated as Drafting and can't be published until it is reviewed again."
    );
    // A draft: there are no readers to reassure.
    await expect(note).not.toContainText("Readers still see");
    await expect(note).not.toContainText("changed in code");
    await expectNoAxeViolations(page, {
      include: '[data-testid="removed-stage-note"]',
    });
  }
  // What changed opens the workflow's settings, which this account may read.
  await expect(
    removedStageNote(page).getByRole("link", { name: "What changed" })
  ).toHaveAttribute("href", "/admin/settings/workflows/review");

  // Its Submit for review takes the note's leading step, as the header's
  // would: the note moves into review, and the note above the form is gone.
  await removedStageNote(page)
    .getByRole("button", { name: "Submit for review" })
    .click();
  await expectStage(page, notes.removed, "inReview");
  await expect(removedStageNote(page)).toHaveCount(0);
  await expect(statusLine(page)).toContainText("In review");
  const moved = await sharedPartOf(page, notes.removed);
  expect(moved.removedStage).toBeNull();
});

/** The note above the form about a stage the workflow no longer has. */
function removedStageNote(page: Page): Locator {
  return page.getByRole("region", {
    name: `Stage “${REMOVED}” no longer exists`,
  });
}

/**
 * The list's table is wider than its box here (the Review column is past the
 * edge), so the box is a tab stop. Its focus ring is a layer over the box that
 * is drawn only while the box has keyboard focus: left over the rows, it hid
 * every cell from axe's contrast check above.
 */
async function expectScrollRingOnKeyboardFocus(page: Page): Promise<void> {
  const box = page
    .locator('[data-frame-part="list-rows"] [role="region"]')
    .filter({ visible: true });
  const ring = box.locator("xpath=following-sibling::span[1]");
  await expect(box).toHaveAttribute("tabindex", "0");
  await expect(ring).toBeHidden();
  // Reached by Tab from the search above it, as a keyboard user reaches it.
  await page.locator("[data-entry-search-input]").focus();
  for (let stop = 0; stop < 40; stop += 1) {
    if (await box.evaluate(element => element === document.activeElement)) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  await expect(box).toBeFocused();
  await expect(ring).toBeVisible();
  expect(
    await ring.evaluate(element => getComputedStyle(element).outlineStyle)
  ).toBe("solid");
  await page.keyboard.press("Shift+Tab");
  await expect(ring).toBeHidden();
}
