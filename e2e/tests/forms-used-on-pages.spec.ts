/**
 * A Forms form placed on page builder pages says where it is used: the form
 * editor's bar shows "Used on 2 pages" and lists them, the Forms list's
 * Pages column counts them, and Delete names them before it deletes.
 *
 * The pages hold the form as the Form block's picker stores it, seeded
 * through the admin API. Black box like the rest of `e2e/`: no product code
 * is imported.
 *
 * @module forms-used-on-pages.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";

async function seedForm(page: Page, stamp: string): Promise<string> {
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Placed ${stamp}`,
      slug: `placed-${stamp}`,
      status: "published",
      fields: [{ type: "email", name: "email", label: "Email" }],
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const id = String(((await form.json()) as { item: { id: string } }).item.id);
  made.add(id);
  return id;
}

async function seedPage(
  page: Page,
  title: string,
  formId: string
): Promise<void> {
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title,
      slug: title.toLowerCase().replaceAll(" ", "-"),
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "placed",
            type: "core/form",
            version: 2,
            props: { form: { provider: "forms", ref: formId } },
          },
        ],
      },
    },
  });
  expect(created.ok(), `seeding ${title}: ${created.status()}`).toBe(true);
}

test("a form on two pages says so, lists them, and names them before Delete", async ({
  page,
}) => {
  const stamp = Date.now().toString(36);
  await gotoAdmin(page, "/collections/forms");
  const formId = await seedForm(page, stamp);
  await seedPage(page, `Contact ${stamp}`, formId);
  await seedPage(page, `Careers ${stamp}`, formId);

  await gotoAdmin(page, `/collections/forms/${formId}`);
  const used = page.getByRole("button", {
    name: /^Used on (at least )?2 pages$/,
  });
  await expect(used).toBeVisible({ timeout: 30_000 });
  await used.click();
  await expect(
    page.getByRole("link", { name: new RegExp(`Contact ${stamp}`) })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: new RegExp(`Careers ${stamp}`) })
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // The form's own menu, not the rail's More.
  await page
    .locator('[data-slot="form-editor-bar"]')
    .getByRole("button", { name: "More" })
    .click();
  await page.getByRole("menuitem", { name: "Delete form…" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`“Contact ${stamp}”`);
  await expect(dialog).toContainText(`“Careers ${stamp}”`);
  await dialog.getByRole("button", { name: "Keep the form" }).click();

  await gotoAdmin(page, "/collections/forms");
  const row = page.getByRole("row", { name: new RegExp(`Placed ${stamp}`) });
  await expect(row).toContainText(/(at least )?2/, { timeout: 30_000 });
});
