/**
 * Right after a save, in a real browser. A save moves the review (an edit can send approved work
 * back to review), so the editor reads the review state again, and until that read lands its
 * steps wait, busy, rather than act on parts the read is about to replace: a step pressed then
 * sends nothing, and pressed once the read is in, it is sent with what the read says.
 *
 * The read is held at the network, not waited out with a timer: the spec lets it through when it
 * has seen what it came to see.
 *
 * And a held Publish, pressed, opens "Ready to publish?" where the editor's width puts it: under
 * the header with its right edge on Publish's on a wide screen, hanging from Publish at 1024px,
 * and as a sheet from the bottom on a phone.
 */
import { expect, type Locator, type Request } from "@playwright/test";

import { chooseFromMainMenu, SAVE_NAME } from "./support/document-bar";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import {
  expectStage,
  leaveNote,
  openNote,
  publishControl,
  readyToPublish,
  resetReviewSettings,
  reviewAnnouncer,
  reviewedNote,
  signInAs,
  statusLine,
  step,
  stepControl,
  type SignedInPerson,
} from "./support/workflow";

// Its people hold the review workflow's steps, which every note's "waiting for" names.
test.describe.configure({ lock: [LOCK.reviewWorkflow] });

/** Whether a request takes a workflow step. */
const takesStep = (request: Request): boolean =>
  request.method() === "POST" && /\/workflows\/steps$/.test(request.url());

test("a step pressed between a save and the review's re-read sends nothing, and is sent once the read lands", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await resetReviewSettings(page);
  const stamp = Date.now().toString(36);
  const id = await reviewedNote(page, `save then step ${stamp}`);
  await step(page, id, "submit");
  await expectStage(page, id, "inReview");

  // The file's own account holds every step and may edit: Approve leads.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, id);
  const approve = stepControl(page, "approve");
  await expect(approve).toHaveAttribute("data-primary", "true");
  await page
    .getByRole("textbox", { name: "Summary" })
    .fill(`Changed while in review, ${stamp}.`);

  // The review state's next read is held until the spec lets it through.
  let release: () => void = () => undefined;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  let readsHeld = 0;
  await page.route("**/workflows/review-state**", async route => {
    readsHeld += 1;
    await held;
    await route.continue();
  });
  const sent: Request[] = [];
  page.on("request", request => {
    if (takesStep(request)) sent.push(request);
  });

  await chooseFromMainMenu(page, SAVE_NAME);
  // Saved, and the read it started is on its way: Approve waits, busy, and
  // keeps its place in the Tab order.
  await expect(approve).toHaveAttribute("aria-busy", "true");
  await expect(approve).toHaveAttribute("aria-disabled", "true");
  await approve.focus();
  await expect(approve).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(approve).toBeFocused();
  // The read the save started is the one being held, so nothing has landed
  // that would let the step go: only then does "nothing was sent" mean the
  // wait held it, rather than the step not having been pressed yet.
  await expect.poll(() => readsHeld).toBeGreaterThan(0);
  await expect(approve).toHaveAttribute("aria-busy", "true");
  expect(sent).toHaveLength(0);

  // Let the held read through; later reads pass the same way, unheld.
  release();
  await expect(approve).not.toHaveAttribute("aria-busy");
  await approve.click();
  await expect(reviewAnnouncer(page)).toHaveText("Approve: done.");
  await expectStage(page, id, "approved");
  await expect.poll(() => sent.length).toBe(1);
  await expect(statusLine(page)).toHaveText("Draft · Approved");
  await leaveNote({ page }, page, id);
});

test("a held Publish opens Ready to publish? under the header, from Publish, or as a sheet, by the editor's width", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await resetReviewSettings(page);
  const people: SignedInPerson[] = [];
  try {
    const publisher = await signInAs(
      browser,
      page.request,
      baseURL ?? "",
      "publisher"
    );
    people.push(publisher);
    const stamp = Date.now().toString(36);
    const id = await reviewedNote(page, `held panel ${stamp}`);
    await step(page, id, "submit");
    await expectStage(page, id, "inReview");

    const box = async (locator: Locator) => {
      const found = await locator.boundingBox();
      expect(found, "drawn on screen").not.toBeNull();
      return found!;
    };

    // Wide enough for the Document panel: under the header, right edges together.
    await publisher.page.setViewportSize({ width: 1440, height: 900 });
    await openNote(publisher.page, id);
    const publish = publishControl(publisher.page);
    await publish.click();
    const panel = readyToPublish(publisher.page);
    await expect(panel).toHaveAttribute("data-held-publish", "below");
    const split = publisher.page.locator("[data-publish-split]");
    const wide = await box(panel);
    expect(wide.y).toBeGreaterThanOrEqual(
      (await box(statusLine(publisher.page))).y +
        (await box(statusLine(publisher.page))).height
    );
    const control = await box(split);
    expect(
      Math.abs(wide.x + wide.width - (control.x + control.width))
    ).toBeLessThanOrEqual(2);
    await publisher.page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    // 1024px: hanging from Publish.
    await publisher.page.setViewportSize({ width: 1024, height: 768 });
    await publish.click();
    await expect(panel).toHaveAttribute("data-held-publish", "hanging");
    const hanging = await box(panel);
    const press = await box(split);
    expect(hanging.y).toBeGreaterThanOrEqual(press.y + press.height);
    expect(hanging.y).toBeLessThanOrEqual(press.y + press.height + 16);
    await publisher.page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    // A phone: a sheet from the bottom of the screen.
    await publisher.page.setViewportSize({ width: 390, height: 844 });
    await publish.click();
    await expect(panel).toHaveAttribute("data-held-publish", "sheet");
    await expect(panel).toBeFocused();
    const sheet = await box(panel);
    expect(Math.round(sheet.y + sheet.height)).toBeGreaterThanOrEqual(843);
    await publisher.page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(publish).toBeFocused();
    await leaveNote(publisher, page, id);
  } finally {
    for (const person of people) await person.close();
  }
});
