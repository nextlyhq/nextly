/**
 * The user fields page in a real admin: fields added through the shared
 * picker, edited in the shared drawer, reordered and deleted from their row's
 * menu, all sent by one save and read back through the API; a saved field's
 * name and type fixed; the built-in fields read-only. And the server's own
 * refusals, which hold whatever the page offers: a custom user field's name
 * is a database column and a key on the user object, where it is assigned
 * over the built-ins, so one named `email` would displace the real address.
 *
 * Safe to write against because the suite owns its database and empties it
 * before every run. Nothing here belongs to anyone.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { includingHidden, test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";

/** The shape the dispatcher actually answers with: everything under `error`. */
interface ApiError {
  error?: {
    code?: string;
    data?: { errors?: Array<{ path: string; code: string; message: string }> };
  };
}

interface Listed {
  id: string;
  name: string;
  label: string;
  description: string | null;
}

/** The user fields as the server holds them, in their order. */
async function listed(request: APIRequestContext): Promise<Listed[]> {
  const list = await request.get("/admin/api/user-fields");
  // `fields`, not `items`: this endpoint answers with its own envelope.
  const body = (await list.json()) as { fields?: Listed[] };
  return body.fields ?? [];
}

const row = (page: Page, name: string) =>
  page.getByTestId(`user-field-row-${name}`);

const drawer = (page: Page) =>
  page.getByRole("complementary", { name: "Field settings" });

/** Adds a field through the page's picker: its type by search, and a label. */
async function addField(page: Page, search: string, label: string) {
  await page.getByRole("button", { name: "Add field" }).click();
  const picker = page.getByRole("dialog");
  const box = picker.getByRole("combobox", { name: "Search field types" });
  await box.fill(search);
  await box.press("Enter");
  await picker.getByRole("textbox", { name: "Label" }).fill(label);
  await picker.getByRole("button", { name: "Add field" }).click();
  await expect(picker).toHaveCount(0);
}

/** Opens a row's ⋯ menu and chooses an item. */
async function fromMenu(page: Page, name: string, item: string) {
  await row(page, name)
    .getByRole("button", { name: /^Actions for/ })
    .click();
  await page.getByRole("menuitem", { name: item }).click();
}

/**
 * Saves the page and waits until nothing is pending. A save with deletes
 * asks first, since each removes a field's values on every account.
 */
async function save(page: Page, { confirmDeletes = false } = {}) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  if (confirmDeletes) {
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete and save" })
      .click();
  }
  // Generous: dev mode compiles the routes on first use.
  await expect(page.getByText("No unsaved changes")).toBeVisible({
    timeout: 15_000,
  });
}

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.usersRoles] });

test.use({ viewport: { width: 1440, height: 900 } });

test("adds, edits, reorders and deletes fields from the list, with one save", async ({
  page,
  request,
}) => {
  await gotoAdmin(page, "/builder/user-fields");
  await addField(page, "text", "Office");
  await addField(page, "text", "Department");
  // The drawer opens on the field just added, its name taken from the label.
  await expect(
    drawer(page).getByRole("textbox", { name: /^Name in the database and API/ })
  ).toHaveValue("department");
  await drawer(page)
    .getByRole("textbox", { name: "Description" })
    .fill("Where they work");
  await expect(page.getByText("2 unsaved changes")).toBeVisible();
  // Nothing reaches the server before the save.
  expect((await listed(request)).map(field => field.name)).not.toContain(
    "office"
  );
  await save(page);
  const created = await listed(request);
  expect(created.map(field => field.name)).toEqual(
    expect.arrayContaining(["office", "department"])
  );
  expect(created.find(field => field.name === "department")?.description).toBe(
    "Where they work"
  );

  // Department moves above Office, by its menu, and the order is saved.
  await fromMenu(page, "department", "Move up");
  await save(page);
  await expect
    .poll(async () => {
      const names = (await listed(request)).map(field => field.name);
      return names.indexOf("department") < names.indexOf("office");
    })
    .toBe(true);

  // Office is relabelled and Department deleted, in one save.
  await fromMenu(page, "office", "Edit settings");
  await drawer(page)
    .getByRole("textbox", { name: "Label", exact: true })
    .fill("Main office");
  await fromMenu(page, "department", "Delete");
  await save(page, { confirmDeletes: true });
  const after = await listed(request);
  expect(after.map(field => field.name)).not.toContain("department");
  expect(after.find(field => field.name === "office")?.label).toBe(
    "Main office"
  );

  // A reload draws what the server holds.
  await page.reload();
  await expect(row(page, "office")).toContainText("Main office");
  // Absent altogether, hidden or not.
  await expect(
    includingHidden(page).getByTestId("user-field-row-department")
  ).toHaveCount(0);
});

test("fixes a saved field's name and type, and says why", async ({ page }) => {
  await gotoAdmin(page, "/builder/user-fields");
  await fromMenu(page, "office", "Edit settings");
  // Both identify the backing column, and the reconciler only ever adds
  // columns: renaming would stand the old one up beside its stranded data.
  await expect(
    drawer(page).getByRole("textbox", { name: /^Name in the database and API/ })
  ).toBeDisabled();
  await expect(
    drawer(page).getByRole("button", { name: "Change type…" })
  ).toHaveCount(0);
  // The label is safe to change, so it stays editable.
  await expect(
    drawer(page).getByRole("textbox", { name: "Label", exact: true })
  ).toBeEnabled();
  await expect(
    drawer(page)
      .getByText(/cannot change once the field exists/i)
      .first()
  ).toBeVisible();
});

test("shows the built-in fields read-only", async ({ page }) => {
  await gotoAdmin(page, "/builder/user-fields");
  await expect(row(page, "email")).toContainText("Built in");
  await expect(
    row(page, "email").getByRole("button", { name: /^Actions for/ })
  ).toHaveCount(0);
});

test("the server refuses a name that would displace a built-in", async ({
  page,
  request,
}) => {
  await gotoAdmin(page, "/builder/user-fields");

  // Through the API the admin itself uses, carrying the session the browser
  // holds: the form disables these inputs, so the server guard is the one that
  // has to hold, and it is the only one a script would ever meet.
  for (const name of ["email", "id", "passwordHash"]) {
    const response = await request.post("/admin/api/user-fields", {
      data: {
        name,
        label: "Displacing",
        type: "text",
        required: false,
        isActive: true,
      },
    });

    expect(response.status(), `creating a field named ${name}`).toBe(400);

    // The reason has to survive the trip, not just the refusal: a rejection
    // that reaches the admin as "an unexpected error occurred" is a bug of its
    // own, and this API has had exactly that one.
    const body = (await response.json()) as ApiError;
    const first = body.error?.data?.errors?.[0];
    expect(first?.path).toBe("name");
    expect(first?.code).toBe("USER_FIELD_NAME_RESERVED");
    expect(first?.message).toContain(name);
  }
});

test("a field the server accepts can be edited on the page", async ({
  page,
  request,
}) => {
  // camelCase is valid to the server and is what `defineConfig()` fields
  // normally look like; the page's own rule for new names is lowercase-only,
  // and must not stop a stored name it did not make from being saved back.
  const created = await request.post("/admin/api/user-fields", {
    data: {
      name: "phoneNumber",
      label: "Phone Number",
      type: "text",
      required: false,
      isActive: true,
    },
  });
  expect(created.status(), "the server accepts camelCase").toBe(201);
  await gotoAdmin(page, "/builder/user-fields");
  await fromMenu(page, "phoneNumber", "Edit settings");
  await drawer(page)
    .getByRole("textbox", { name: "Label", exact: true })
    .fill("Mobile Number");
  await save(page);
  const saved = (await listed(request)).find(
    field => field.name === "phoneNumber"
  );
  expect(saved?.label).toBe("Mobile Number");
});

test("the server refuses a rename, and says why", async ({ request }) => {
  const field = (await listed(request)).find(f => f.name === "office");
  expect(field, "office should exist from the first test").toBeTruthy();
  const renamed = await request.patch(`/admin/api/user-fields/${field!.id}`, {
    data: { name: "email" },
  });
  expect(renamed.status()).toBe(400);
  // The refusal alone is not the claim: "says why" is.
  const body = (await renamed.json()) as ApiError;
  const error = body.error?.data?.errors?.[0];
  expect(error?.path).toBe("name");
  expect(error?.code).toBe("USER_FIELD_NAME_IMMUTABLE");
  // A label-only edit still goes through: the guard rejects a change to the
  // field's identity, not every write.
  const relabelled = await request.patch(
    `/admin/api/user-fields/${field!.id}`,
    { data: { label: "Head office" } }
  );
  expect(relabelled.status()).toBe(200);
});
