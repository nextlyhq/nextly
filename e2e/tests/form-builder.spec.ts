/**
 * The form builder against a real server: fields are added through the shared
 * field picker and edited in the shared settings panel, reordered without a
 * pointer, refused deletion while something else refers to them, and saved
 * with the form's own save. These flows cross the plugin, the SDK's field UI
 * and the shared catalog: the seams unit tests mock away.
 */
import { expect, type Page } from "@playwright/test";

import { includingHidden, test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { deleteFormsAfterThisFile } from "./support/made-forms";
import { SEEDED_USER } from "./support/session.mjs";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

/** Adds a field through the picker: its type, found by search, and a label. */
async function addField(page: Page, search: string, label: string) {
  await page.getByRole("button", { name: "Add field" }).first().click();
  // The picker by its name: on a narrow window the new field's settings
  // open as a dialog of their own as the picker closes.
  const picker = page.getByRole("dialog", { name: "Add a field" });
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

/** Opens a page of the form editor through its tab, a link in the header. */
async function openPage(page: Page, label: string) {
  await page
    .getByRole("navigation", { name: "Form pages" })
    .getByRole("link", { name: new RegExp(`^${label}`) })
    .click();
}

/** The form editor's Save, in the admin's top bar. */
const saveButton = (page: Page) =>
  page.getByRole("banner").getByRole("button", { name: "Save", exact: true });

/**
 * A new form named `name` and this run's stamp, on the create page. Stamped
 * because a form's slug comes from its name, and a second run on the same
 * database is refused the first one's; the heading still contains `name`.
 */
async function newForm(page: Page, name: string) {
  await gotoAdmin(page, "/collections/forms/create");
  // The name is typed on Settings; the header shows it once given.
  await openPage(page, "Settings");
  await page
    .getByRole("textbox", { name: "Name" })
    .fill(`${name} ${Date.now()}`);
  await openPage(page, "Builder");
}

/** Creates the form, then opens it again from its own address. */
async function createAndReopen(page: Page, name: string) {
  await saveButton(page).click();
  // A new form carries on at its own edit address. Dev cold-compiles routes,
  // so the save and the next page get a generous window.
  await expect(page).toHaveURL(/\/collections\/forms\/(?!create$)[^/]+$/, {
    timeout: 30_000,
  });
  made.addFromUrl(page.url());
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({
    timeout: 30_000,
  });
}

const cards = (page: Page) => page.locator('ul[aria-label="Form fields"] li');

test("adds, edits and reorders a field", async ({ page }) => {
  await newForm(page, "E2E Form");
  await addField(page, "email", "Email");
  await addField(page, "text", "Company");

  // Names come from the labels.
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).nth(0)).toContainText("email");
  await expect(cards(page).nth(1)).toContainText("company");

  // The newest field's settings are open in the panel docked beside the list.
  const panel = page.getByRole("complementary", { name: "Field settings" });
  await expect(panel.getByRole("textbox", { name: "Name" })).toHaveValue(
    "company"
  );
  await panel
    .getByRole("textbox", { name: "Help text" })
    .fill("Where you work");

  // Close the settings so the two cards have comparable heights (dnd-kit's
  // keyboard sorting picks targets by coordinates), then reorder with the
  // keyboard alone: lift the Company card, move it up, drop. The pauses give
  // dnd-kit a frame to process each keyboard event.
  await panel.getByRole("button", { name: "Close field settings" }).click();
  const handle = page.getByRole("button", { name: /Reorder Company/ });
  await handle.focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(250);
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(250);
  await page.keyboard.press("Space");
  await expect(cards(page).nth(0)).toContainText("company");

  // The order and the edit were saved with the form, not only shown.
  await createAndReopen(page, "E2E Form");
  await expect(cards(page).nth(0)).toContainText("company", {
    timeout: 30_000,
  });
  await page
    .getByRole("button", { name: /^Company/ })
    .first()
    .click();
  await expect(
    page
      .getByRole("complementary", { name: "Field settings" })
      .getByRole("textbox", { name: "Help text" })
  ).toHaveValue("Where you work");
});

test("saves and reloads, with no database review", async ({ page }) => {
  await newForm(page, "E2E Saved Form");
  await addField(page, "email", "Email");
  await createAndReopen(page, "E2E Saved Form");

  // A field added to a saved form is stored with the form itself: the save
  // asks nothing about the database, and the page holds the change after a
  // reload.
  await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
  await addField(page, "number", "Guests");
  await saveButton(page).click();
  await expect(page.getByText("Form saved")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.reload();
  await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
  await expect(cards(page).nth(1)).toContainText("guests");
});

test("refuses to delete a field another refers to", async ({ page }) => {
  await newForm(page, "E2E Guarded Form");
  await addField(page, "email", "Email");
  await addField(page, "text", "Company");

  // Company shows only once Email is answered: a condition in the form's own
  // editor, which defaults to the first other field.
  const panel = page.getByRole("complementary", { name: "Field settings" });
  await panel.getByRole("tab", { name: "Conditions" }).click();
  await panel
    .getByRole("checkbox", { name: /Enable conditional logic/ })
    .click();
  await panel.getByRole("button", { name: /Add Condition/i }).click();

  // Email is now referred to, so its Delete is refused; Company's is not.
  await page.getByRole("button", { name: "Actions for Email" }).click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Actions for Company" }).click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeEnabled();
  await page.keyboard.press("Escape");

  // The condition was saved with the form, so the refusal survives a reload.
  await createAndReopen(page, "E2E Guarded Form");
  await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
  await page.getByRole("button", { name: "Actions for Email" }).click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
});

test("seeds a default notification, edits it on its own page, and guards referenced fields", async ({
  page,
}) => {
  await newForm(page, "E2E Notifications Form");

  // One email field for reply-to / condition targets.
  await addField(page, "email", "Email");

  // A new form arrives pre-seeded with one admin-notification rule, ready to
  // send with the starter message rather than waiting for one.
  await openPage(page, "Notifications");
  const rule = () =>
    page
      .getByRole("list", { name: "Notifications" })
      .getByRole("listitem")
      .filter({ hasText: "Admin notification" });
  await expect(rule()).toContainText("Message: Form submission");
  await expect(
    includingHidden(page).getByText("No template — will not send")
  ).toHaveCount(0);

  // The rule opens on a page of its own, at the form's own address, and the
  // form not yet saved stays as it is: nothing asks to save or discard it.
  await rule().getByRole("link", { name: "Admin notification" }).click();
  await expect(page).toHaveURL(/[?&]section=/);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue(
    "Admin notification"
  );

  await page
    .getByRole("textbox", { name: "Add to Team addresses" })
    .fill("team@example.com");
  await page.keyboard.press("Enter");

  await page.getByRole("combobox", { name: "Reply-To" }).click();
  await page.getByRole("option", { name: "The visitor, field: Email" }).click();

  await page.getByRole("radio", { name: "Only when…" }).click();
  await expect(
    page.getByRole("combobox", { name: "Condition 1 field" })
  ).toHaveText("Email");
  await page.getByRole("combobox", { name: "Condition 1 comparison" }).click();
  await page.getByRole("option", { name: "is not empty" }).click();

  // No save press: the page writes through to the form as it is edited, and
  // the form's own Save is the only commit. The list says so, from the same
  // state the page writes.
  await page.getByRole("link", { name: "All notifications" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(rule()).toContainText("team@example.com");
  await expect(rule()).toContainText("Only when Email is not empty");

  // The email field is referenced by the rule's reply-to and condition, so
  // its delete is blocked back on the Builder tab.
  await openPage(page, "Builder");
  await page.getByRole("button", { name: "Actions for Email" }).click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeDisabled();
  await page.keyboard.press("Escape");

  // Round trip: the rule, its condition, and the guard all persist.
  await createAndReopen(page, "E2E Notifications Form");
  await openPage(page, "Notifications");
  await expect(rule()).toContainText("team@example.com", { timeout: 30_000 });
  await expect(rule()).toContainText("Only when Email is not empty");
});

test("chooses who is told in the Inbox, and keeps the choice with the form", async ({
  page,
}) => {
  await newForm(page, "E2E Inbox Form");
  await addField(page, "email", "Email");

  // The row lives in Settings › After someone submits, and starts empty.
  const afterSubmit = () =>
    page.getByRole("region", { name: "After someone submits" });
  const search = () =>
    afterSubmit().getByRole("searchbox", { name: "Tell in the Inbox" });
  const chosen = () =>
    afterSubmit().getByRole("list", { name: "People chosen" });
  await openPage(page, "Settings");
  await expect(search()).toBeVisible({ timeout: 30_000 });
  await expect(afterSubmit().getByText("No one chosen")).toBeVisible();

  // The seeded dev user, a super-admin by a known address, is found by it.
  // The file's own account would not do: every spec file's is named alike.
  await search().fill(SEEDED_USER.email);
  await afterSubmit()
    .getByRole("list", { name: "People to add" })
    .getByRole("button")
    .filter({ hasText: SEEDED_USER.email })
    .click();
  // Named as the playground's seed names the user.
  await expect(
    chosen().getByRole("button", { name: "Remove Dev User" })
  ).toBeVisible();

  // The choice is saved with the form: after a reload the chip comes back,
  // named from the stored id alone.
  await createAndReopen(page, "E2E Inbox Form");
  await openPage(page, "Settings");
  await expect(
    chosen().getByRole("button", { name: "Remove Dev User" })
  ).toBeVisible({ timeout: 30_000 });

  // Removing the person is saved the same way, leaving no one chosen.
  await chosen().getByRole("button", { name: "Remove Dev User" }).click();
  await expect(afterSubmit().getByText("No one chosen")).toBeVisible();
  await saveButton(page).click();
  await expect(page.getByText("Form saved")).toBeVisible({
    timeout: 30_000,
  });
  await page.reload();
  await expect(search()).toBeVisible({ timeout: 30_000 });
  await expect(afterSubmit().getByText("No one chosen")).toBeVisible();
});

test("the preview is an interactive simulation with real confirmation", async ({
  page,
}) => {
  // Self-sufficient: the preview needs no saved form — the builder state
  // previews live, so an unsaved form with one field is enough.
  await newForm(page, "E2E Preview Form");
  await addField(page, "email", "Email");
  await openPage(page, "Preview");

  // Inputs are enabled — this is a simulation, not a screenshot.
  const emailInput = page.getByRole("textbox", { name: /^Email/ });
  await expect(emailInput).toBeEnabled();
  await emailInput.fill("visitor@example.com");

  // The simulated submit shows the form's real confirmation behavior.
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByText("Thank you for your submission!")).toBeVisible();

  // Reset returns to a fresh form.
  await page.getByRole("button", { name: "Fill again" }).click();
  await expect(emailInput).toHaveValue("");

  // The device toggle must genuinely resize the simulated pane. The pane
  // widths come from utility classes in the compiled admin stylesheet, so a
  // class the stylesheet fails to emit leaves both modes rendering at the
  // same width — measure the pane (via its full-width input) instead of
  // trusting the toggle state.
  const desktopWidth = (await emailInput.boundingBox())?.width ?? 0;
  expect(desktopWidth).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Phone" }).click();
  // boundingBox() returns null while the pane is detached mid-transition; a
  // null-to-zero fallback would let that transient state pass the narrower
  // check, so only a real, positive measurement may satisfy the poll.
  await expect
    .poll(
      async () => {
        const box = await emailInput.boundingBox();
        return box !== null && box.width > 0 && box.width < desktopWidth;
      },
      { message: "mobile preview should be narrower than desktop" }
    )
    .toBe(true);
});
