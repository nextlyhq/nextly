/**
 * A Forms form on a published page that posts to the receiver's own
 * address, refused with JavaScript off for an answer the browser can't
 * check: the visitor comes back to that field, with why beside it and focus
 * on it. A form with a file field always posts there, since only the
 * receiver reads files under the form's own size limits; a form without one
 * posts to its page (`forms-refused-on-the-page.spec.ts`).
 *
 * Seeded through the admin API, as `forms-choice-extras-on-a-page.spec.ts`
 * seeds its form and page. Black box like the rest of `e2e/`: no product
 * code is imported.
 *
 * @module forms-refusal-beside-the-field.spec
 */
import { expect, type Browser, type Page } from "@playwright/test";

import { test } from "./support/test";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

/**
 * A form with a name, a required set of checkboxes, a dropdown and a file
 * field, which keeps its post at the receiver's address, on a page.
 */
async function seed(page: Page): Promise<{ slug: string }> {
  const stamp = stampOf();
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Words ${stamp}`,
      slug: `words-${stamp}`,
      status: "published",
      fields: [
        { type: "text", name: "name", label: "Name", required: true },
        {
          type: "select",
          name: "days",
          label: "Days",
          required: true,
          allowMultiple: true,
          options: [
            { label: "Monday", value: "mon" },
            { label: "Tuesday", value: "tue" },
          ],
        },
        {
          type: "select",
          name: "where",
          label: "Where",
          options: [
            { label: "North", value: "north" },
            { label: "South", value: "south" },
          ],
        },
        { type: "file", name: "papers", label: "Papers" },
      ],
      settings: { confirmationType: "message", successMessage: "Thanks." },
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const formId = String(
    ((await form.json()) as { item: { id: string } }).item.id
  );
  made.add(formId);
  const slug = `words-page-${stamp}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Words page ${stamp}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "words",
            type: "core/form",
            version: 2,
            props: { form: { provider: "forms", ref: formId } },
          },
        ],
      },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  return { slug };
}

/** A visitor signed in to nothing, JavaScript off. */
async function visitor(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1280, height: 900 },
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  return { context, page: await context.newPage() };
}

test.describe("a Forms form refused on a published page", () => {
  test("says why a refused field was refused, beside it, with JavaScript off", async ({
    page,
    browser,
    baseURL,
  }) => {
    // The first visit to each route compiles it in the dev server.
    test.slow();
    const { slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(browser, baseURL);
    try {
      await visitorPage.goto(`/${slug}`);
      const name = visitorPage.getByLabel(/^Name/);
      await expect(name).toBeVisible({ timeout: 30_000 });
      // Must-be-found: the reasons are drawn, every one hidden until named.
      const refusals = visitorPage.locator("[data-nx-form-refusal]");
      await expect(refusals).toHaveCount(4);
      const shown = visitorPage.locator("[data-nx-form-refusal]:visible");
      await expect(shown).toHaveCount(0);

      // A set of checkboxes can't be required by the browser: the server
      // refuses it, and the visitor comes back to it.
      await name.fill("Ada");
      await visitorPage.getByRole("button", { name: "Submit" }).click();
      await expect(visitorPage).toHaveURL(/#form-words-invalid-1$/);

      // Only that field's reason is shown, inside the field it names.
      await expect(shown).toHaveCount(1);
      const reason = visitorPage
        .getByRole("group", { name: /^Days/ })
        .locator("[data-nx-form-refusal]:visible");
      await expect(reason).toHaveAttribute("id", "form-words-invalid-1");
      await expect(reason).toHaveText(
        "Days: Please select at least one option"
      );
      // Focus lands on it, so a keyboard and a screen reader start there.
      await expect(reason).toBeFocused();
    } finally {
      await context.close();
    }
  });
});
