/**
 * A translation whose source changed is reviewed on its translation page, for
 * a text inside rows as for a field of the document's own: what changed in the
 * source beside the translation as it stands, said even where no suggestion is
 * held, and kept as it is from there.
 *
 * Runs on the translator notes, whose slides have one caption per language,
 * on a site of English (the default), Spanish and Arabic.
 *
 * @module tests/translation-page-out-of-date
 */
import { expect, type Page } from "@playwright/test";

import { uniqueTag } from "./support/accounts";
import { gotoAdmin } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import { createEntry, expectOk } from "./support/runtime-collection";
import { test } from "./support/test";

const NOTES = "/admin/api/collections/translator-notes/entries";
const notePath = (id: string) =>
  `/translations/collections/translator-notes/${id}?locale=ar`;
const ARABIC_CAPTION = "الشريحة الثانية";

interface Slide {
  id?: string;
  caption?: string | null;
  position?: number;
}

async function slidesIn(
  page: Page,
  id: string,
  language: string
): Promise<Slide[]> {
  const read = await page.request.get(
    `${NOTES}/${id}?locale=${language}&fallback-locale=none`
  );
  await expectOk(read, `reading the note in ${language}`);
  return ((await read.json()) as { slides: Slide[] }).slides;
}

/**
 * A note with two slides in English, the second's caption translated into
 * Arabic on its page, then changed in English: the Arabic is out of date.
 */
async function outOfDateNote(page: Page): Promise<string> {
  const id = await createEntry(page.request, "translator-notes", {
    title: `Reviewed note ${uniqueTag()}`,
    slides: [
      { caption: "First slide", position: 1 },
      { caption: "Second slide", position: 2 },
    ],
  });
  await gotoAdmin(page, notePath(id));
  const second = page.getByRole("group", {
    name: "Slides 2, Caption",
    exact: true,
  });
  await second.getByRole("textbox").fill(ARABIC_CAPTION);
  await page.getByRole("button", { name: /^Save( draft)?$/ }).click();
  await expect(page.getByText("Arabic saved", { exact: true })).toBeVisible();
  // A second later, so the English change is written after the Arabic on a
  // database whose timestamps keep whole seconds.
  await new Promise(resolve => setTimeout(resolve, 1100));
  const [one, two] = await slidesIn(page, id, "en");
  await expectOk(
    await page.request.patch(`${NOTES}/${id}?locale=en`, {
      data: {
        slides: [one, { ...two, caption: "Second slide, revised" }],
        _overwrite: true,
      },
    }),
    "changing the English caption"
  );
  return id;
}

test("a text inside rows whose source changed is reviewed and kept as it is", async ({
  page,
}) => {
  const id = await outOfDateNote(page);
  await gotoAdmin(page, notePath(id));

  const second = page.getByRole("group", {
    name: "Slides 2, Caption",
    exact: true,
  });
  await expect(second.getByText("out of date")).toBeVisible();
  // The text beside it is not out of date, and has nothing to review.
  await expect(
    page.getByRole("button", { name: "What changed: Slides 1, Caption" })
  ).toHaveCount(0);

  await page
    .getByRole("button", { name: "What changed: Slides 2, Caption" })
    .click();
  const review = page.getByRole("group", {
    name: "Out of date: Slides 2, Caption",
  });
  await expect(review).toBeVisible();
  await expect(review).toContainText("revised");
  await expect(review).toContainText(ARABIC_CAPTION);
  // No suggestion is held for it, and the review says so.
  await expect(review.getByText("No suggestion yet")).toBeVisible();
  await expectNoAxeViolations(page);

  await review
    .getByRole("button", { name: "Keep current: Slides 2, Caption" })
    .click();
  await expect(
    page.getByText("Slides 2, Caption kept as it is.", { exact: true })
  ).toBeVisible();
  await expect(second.getByText("out of date")).toHaveCount(0);
  // Kept as it is: the Arabic caption is the one written before.
  const arabic = await slidesIn(page, id, "ar");
  expect(arabic.map(slide => slide.caption ?? null)).toEqual([
    null,
    ARABIC_CAPTION,
  ]);
});
