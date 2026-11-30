import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "../support/admin";
import { signIn } from "../support/production-sign-in";
import { test } from "../support/visible";

/**
 * Custom user fields on a PRODUCTION build: their page is not offered, its
 * addresses leave as a schema-builder address does, a change to a field sent
 * anyway is refused, and a user's value in a custom field is still saved.
 *
 * A user field's definition is schema (a column of the users' extension
 * table), so production refuses to change it, as it refuses the builder's
 * changes; the definitions and every user's values stay readable and
 * writable. The field the form saves, Department, is made by the playground's
 * seed in development, before the build, as a site's own fields are made
 * before it is deployed.
 *
 * @module tests/production/user-fields-production
 */

const API = "/admin/api";

/** Distinctive per run, so reading it back cannot be a coincidence. */
const DEPARTMENT = `Sales ${Date.now().toString(36)}`;

/** The user fields addresses an admin could open by hand. */
const ADDRESSES = [
  "/admin/users/fields",
  "/admin/users/fields/create",
  "/admin/users/fields/edit/any-field",
];

/** The signed-in admin's own id, from the session the admin reads. */
async function ownId(page: Page): Promise<string> {
  const me = await page.request.get(`${API}/me`);
  expect(me.ok(), await me.text()).toBe(true);
  const body = (await me.json()) as {
    item?: { id?: string };
    id?: string;
  };
  const id = body.item?.id ?? body.id;
  expect(id, "the signed-in user's id").toBeTruthy();
  return String(id);
}

test.describe("custom user fields on a production build", () => {
  test("offers no user fields page, refuses a field change, and saves a user's value", async ({
    page,
  }) => {
    await signIn(page);

    // 1. The Users page offers no Fields action. Create User first: the
    // header is drawn, so the absence is not an undrawn header's.
    await gotoAdmin(page, "/users");
    await expect(page.getByRole("link", { name: "Create User" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole("link", { name: "Fields" })).toHaveCount(0);

    // 2. Each address leaves for the dashboard, as a builder address does.
    for (const address of ADDRESSES) {
      await page.goto(address);
      await page.waitForURL(url => url.pathname === "/admin", {
        timeout: 30_000,
      });
      await expect(page.locator("main")).toBeVisible();
    }

    // 3. A field change sent anyway is refused, and the definitions are
    // still read, Department among them.
    const refused = await page.request.post(`${API}/user-fields`, {
      data: { name: "qa_probe", label: "QA probe", type: "text" },
    });
    expect(refused.status()).toBe(403);
    const body = (await refused.json()) as {
      error?: { code?: string; message?: string };
    };
    expect(body.error?.code).toBe("BUILDER_DISABLED");
    expect(body.error?.message).toContain("off in production");
    const listed = await page.request.get(`${API}/user-fields`);
    expect(listed.ok()).toBe(true);
    const fields = JSON.stringify(await listed.json());
    expect(fields).toContain("department");
    expect(fields).not.toContain("qa_probe");

    // 4. The user edit form saves a value in the custom field, kept on reload.
    const id = await ownId(page);
    await gotoAdmin(page, `/users/edit/${id}`);
    const department = page.getByRole("textbox", { name: "Department" });
    await expect(department).toBeVisible({ timeout: 30_000 });
    await department.fill(DEPARTMENT);
    await page.getByRole("button", { name: /^(Save|Update)/ }).click();
    await expect(
      page.getByText(/updated/i).first(),
      "the save is confirmed"
    ).toBeVisible({ timeout: 30_000 });
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Department" })).toHaveValue(
      DEPARTMENT,
      { timeout: 30_000 }
    );
  });
});
