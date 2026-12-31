/**
 * A choice field's own settings in the form builder, against a real server:
 * a description line under a radio list's option, and a dropdown's
 * placeholder, typed beside the choices, saved with the form and still
 * there after a reload.
 */
import { expect, type Page } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

/** Adds a field through the picker: its type, found by search, and a label. */
async function addField(page: Page, search: string, label: string) {
  await page.getByRole("button", { name: "Add field" }).first().click();
  const picker = page.getByRole("dialog");
  await picker
    .getByRole("combobox", { name: "Search field types" })
    .fill(search);
  await picker
    .getByRole("combobox", { name: "Search field types" })
    .press("Enter");
  await picker.getByRole("textbox", { name: "Label" }).fill(label);
  await picker.getByRole("button", { name: "Add field" }).click();
  await expect(picker).toHaveCount(0);
}

/** Adds an option to the open field's choices, labelled `label`. */
async function addOption(page: Page, label: string) {
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("textbox", { name: "Option label" }).last().fill(label);
}

const saveButton = (page: Page) =>
  page.getByRole("banner").getByRole("button", { name: "Save", exact: true });

test("saves a radio option's description and a dropdown's placeholder", async ({
  page,
}) => {
  const name = `E2E Choices ${Date.now()}`;
  await gotoAdmin(page, "/collections/forms/create");
  await page
    .getByRole("navigation", { name: "Form pages" })
    .getByRole("link", { name: /^Settings/ })
    .click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page
    .getByRole("navigation", { name: "Form pages" })
    .getByRole("link", { name: /^Builder/ })
    .click();

  await addField(page, "radio", "Plan");
  await addOption(page, "Pay by the hour");
  await page
    .getByRole("button", { name: "Add description to Pay by the hour" })
    .click();
  await page
    .getByRole("textbox", { name: "Description of Pay by the hour" })
    .fill("Billed in 15-minute steps");

  await addField(page, "select", "Location");
  await addOption(page, "North");
  // A one-choice dropdown's options show one line: no description here.
  await expect(
    page.getByRole("button", { name: "Add description to North" })
  ).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "Placeholder" })
    .fill("Select a location");
  await expect(page.getByRole("switch", { name: "Start empty" })).toBeChecked();

  await saveButton(page).click();
  // A new form carries on at its own edit address; dev cold-compiles routes.
  await expect(page).toHaveURL(/\/collections\/forms\/(?!create$)[^/]+$/, {
    timeout: 30_000,
  });
  made.addFromUrl(page.url());
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({
    timeout: 30_000,
  });

  await page
    .getByRole("button", { name: /Plan/, expanded: false })
    .first()
    .click();
  await expect(
    page.getByRole("textbox", { name: "Description of Pay by the hour" })
  ).toHaveValue("Billed in 15-minute steps");
  await page
    .getByRole("button", { name: /Location/, expanded: false })
    .first()
    .click();
  await expect(page.getByRole("textbox", { name: "Placeholder" })).toHaveValue(
    "Select a location"
  );
});
