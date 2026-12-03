/**
 * A Forms form on a published page: refused with JavaScript off for an
 * answer the browser can't check, the visitor comes back to that field with
 * why beside it and focus on it; and on a page in a second language, the
 * words its author didn't write are that language's.
 *
 * Seeded through the admin API, as `forms-choice-extras-on-a-page.spec.ts`
 * seeds its form and page. Black box like the rest of `e2e/`: no product
 * code is imported.
 *
 * @module forms-words-and-refusals-on-a-page.spec
 */
import { expect, type Browser, type Page } from "@playwright/test";

import { test } from "./support/test";

const API = "/admin/api";

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

/** A form with a name, a required set of checkboxes and a dropdown, on a page. */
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
      ],
      settings: { confirmationType: "message", successMessage: "Thanks." },
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const formId = String(
    ((await form.json()) as { item: { id: string } }).item.id
  );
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

test.describe("a Forms form's words and refusals on a published page", () => {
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
      await expect(refusals).toHaveCount(3);
      for (const each of await refusals.all()) await expect(each).toBeHidden();

      // A set of checkboxes can't be required by the browser: the server
      // refuses it, and the visitor comes back to it.
      await name.fill("Ada");
      await visitorPage.getByRole("button", { name: "Submit" }).click();
      await expect(visitorPage).toHaveURL(/#form-words-invalid-1$/);

      const reason = visitorPage.locator("#form-words-invalid-1");
      await expect(reason).toBeVisible();
      await expect(reason).toHaveText(
        "Days: Please select at least one option"
      );
      // Focus lands on it, so a keyboard and a screen reader start there.
      await expect(reason).toBeFocused();
      // Only that field's reason is shown.
      await expect(visitorPage.locator("#form-words-invalid-0")).toBeHidden();
      await expect(visitorPage.locator("#form-words-invalid-2")).toBeHidden();
      // Inside the field it names, beside its choices.
      await expect(
        visitorPage
          .getByRole("group", { name: /^Days/ })
          .locator("#form-words-invalid-1")
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("shows the words its author didn't write in the page's language", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.slow();
    const { slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(browser, baseURL);
    try {
      // The playground's second language, Spanish, at its own addresses.
      await visitorPage.goto(`/es/${slug}`);
      const where = visitorPage.getByRole("combobox", { name: /^Where/ });
      await expect(where).toBeVisible({ timeout: 30_000 });
      await expect(where.locator("option").first()).toHaveText("Selecciona…");
      await expect(
        visitorPage.getByRole("button", { name: "Enviar" })
      ).toBeVisible();
      await expect(visitorPage.getByText("* Obligatorio")).toBeVisible();

      // And in the default language, English.
      await visitorPage.goto(`/${slug}`);
      await expect(
        visitorPage
          .getByRole("combobox", { name: /^Where/ })
          .locator("option")
          .first()
      ).toHaveText("Choose…");
      await expect(
        visitorPage.getByRole("button", { name: "Submit" })
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
