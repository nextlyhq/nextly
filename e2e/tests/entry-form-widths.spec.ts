/**
 * A field's width in the entry editor, laid out once at any depth: a 50%
 * field takes half of the row it sits in at the top level, in a group, in
 * repeating rows, and in a group inside repeating rows; and on a phone, where
 * the form is narrower than 640 px, every field is full width.
 *
 * The collection is made at runtime, as the other Builder specs make theirs,
 * since the playground's collections are code-first.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createEntry,
  createRuntimeCollection,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { test } from "./support/test";

test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

/** A text field as the Builder stores one, at a width. */
const half = (name: string, label: string) => ({
  name,
  type: "text",
  label,
  required: false,
  unique: false,
  index: false,
  admin: { width: "50%" },
});

const container = (
  type: "group" | "repeater",
  name: string,
  label: string,
  fields: readonly Record<string, unknown>[]
) => ({
  name,
  type,
  label,
  required: false,
  unique: false,
  index: false,
  fields,
});

/**
 * The column a labelled field takes in its row: the row's direct child that
 * holds the field, and the row's own box.
 */
async function columnAndRow(
  page: Page,
  label: string,
  nth = 0
): Promise<{ column: Locator; row: Locator }> {
  const input = page.getByLabel(label, { exact: true }).nth(nth);
  const column = input.locator(
    'xpath=ancestor::*[parent::*[@data-slot="field-row-columns"]][1]'
  );
  const row = column.locator("xpath=..");
  await expect(column).toBeVisible();
  return { column, row };
}

/** A column's share of its row's width, as a fraction. */
async function shareOf(page: Page, label: string, nth = 0): Promise<number> {
  const { column, row } = await columnAndRow(page, label, nth);
  const [c, r] = await Promise.all([column.boundingBox(), row.boundingBox()]);
  if (c === null || r === null) throw new Error(`${label} has no box`);
  return c.width / r.width;
}

test.describe("field widths in the entry editor", () => {
  let slug = "";

  test.beforeEach(async ({ page }, info) => {
    slug = `widths_${info.workerIndex}_${Date.now()}`;
    await createRuntimeCollection(page.request, slug, [
      half("first_name", "First name"),
      half("last_name", "Last name"),
      container("group", "address", "Address", [
        half("street", "Street"),
        half("city", "City"),
      ]),
      container("repeater", "people", "People", [
        half("person_name", "Person name"),
        half("person_role", "Person role"),
        container("group", "contact", "Contact", [
          half("phone", "Phone"),
          half("email", "Email address"),
        ]),
      ]),
    ]);
  });

  test.afterEach(async ({ page }) => {
    await removeRuntimeCollection(page.request, slug);
  });

  test("a 50% field is half its row at every depth, and never half of its half", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await createEntry(page.request, slug, {
      title: "Widths",
      people: [{ person_name: "Ada", person_role: "Author", contact: {} }],
    });
    await gotoAdmin(page, `/collections/${slug}/${id}`);

    // Half of a row is half its width less half the gap between the two.
    for (const label of ["First name", "Street", "Person name", "Phone"]) {
      const share = await shareOf(page, label);
      expect(share, `${label}'s share of its row`).toBeGreaterThan(0.45);
      expect(share, `${label}'s share of its row`).toBeLessThan(0.51);
    }
  });

  test("on a phone every field is full width, one under another", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const id = await createEntry(page.request, slug, {
      title: "Widths",
      people: [{ person_name: "Ada", person_role: "Author", contact: {} }],
    });
    await gotoAdmin(page, `/collections/${slug}/${id}`);

    for (const label of ["First name", "Street", "Person name", "Phone"]) {
      expect(await shareOf(page, label), label).toBeGreaterThan(0.98);
    }
  });
});
