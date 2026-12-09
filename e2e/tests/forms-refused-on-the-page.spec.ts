/**
 * A Forms form on a published page, refused by the server: the page comes
 * back with every refused field marked and its reason beside it, a summary
 * of them all at the top, focused, and every answer the visitor gave still
 * in its field. With JavaScript off the page answers the post with itself;
 * with it on, the form is drawn again in place. Fixed and sent again, the
 * form says it was sent; the page itself holds no answers afterwards.
 *
 * Only a page drawing such a form loads its small client part.
 *
 * Seeded through the admin API, as `forms-refusal-beside-the-field.spec.ts`
 * seeds its form and page. Black box like the rest of `e2e/`: no product
 * code is imported.
 *
 * @module forms-refused-on-the-page.spec
 */
import { expect, type Browser, type Page } from "@playwright/test";

import { clientReferencesOf } from "./support/client-references";
import { test } from "./support/test";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

/**
 * A form whose refusals only the server can make (a set of checkboxes with
 * none ticked, and "Other" picked with its box empty), placed on a page.
 */
async function seed(page: Page): Promise<{ slug: string }> {
  const stamp = stampOf();
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Redraw ${stamp}`,
      slug: `redraw-${stamp}`,
      status: "published",
      fields: [
        { type: "text", name: "name", label: "Name", required: true },
        { type: "email", name: "email", label: "Email" },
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
          type: "radio",
          name: "topic",
          label: "Topic",
          required: true,
          otherChoice: { label: "Something else" },
          options: [{ label: "Sales", value: "sales" }],
        },
      ],
      settings: { confirmationType: "message", successMessage: "Thanks." },
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const formId = String(
    ((await form.json()) as { item: { id: string } }).item.id
  );
  made.add(formId);
  const slug = `redraw-page-${stamp}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Redraw page ${stamp}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "redraw",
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

/** A visitor signed in to nothing, JavaScript on or off. */
async function visitor(
  browser: Browser,
  baseURL: string | undefined,
  javaScriptEnabled: boolean
) {
  const context = await browser.newContext({
    javaScriptEnabled,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1280, height: 900 },
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  return { context, page: await context.newPage() };
}

/** Fill the form as a visitor who forgets two answers only the server checks. */
async function sendWithTwoRefusals(visitorPage: Page, name: string) {
  await visitorPage.getByLabel(/^Name/).fill(name);
  await visitorPage.getByLabel(/^Email/).fill("ada@example.com");
  await visitorPage.getByRole("radio", { name: "Something else" }).check();
  await visitorPage.getByRole("button", { name: "Submit" }).click();
}

/** What the page shows once the server refused Days and Topic. */
async function expectTwoRefusals(visitorPage: Page, name: string) {
  const summary = visitorPage.locator("#form-redraw-invalid:visible");
  await expect(summary).toBeVisible({ timeout: 30_000 });
  // The summary names both, each linking to its field, and has focus.
  const links = summary.getByRole("link");
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveText(/^Days: /);
  await expect(links.nth(1)).toHaveText(/^Topic: /);
  await expect(summary).toBeFocused();
  // Each refused field says why beside it, and is marked refused.
  const days = visitorPage.getByRole("group", { name: /^Days/ });
  const topic = visitorPage.getByRole("group", { name: /^Topic/ });
  await expect(days.locator("[data-nx-form-refused]")).toBeVisible();
  await expect(topic.locator("[data-nx-form-refused]")).toBeVisible();
  await expect(days).toHaveAttribute("aria-invalid", "true");
  await expect(topic).toHaveAttribute("aria-invalid", "true");
  // Every answer given is still there, as text.
  await expect(visitorPage.getByLabel(/^Name/)).toHaveValue(name);
  await expect(visitorPage.getByLabel(/^Email/)).toHaveValue("ada@example.com");
  await expect(
    visitorPage.getByRole("radio", { name: "Something else" })
  ).toBeChecked();
  // A field not refused is not marked.
  await expect(visitorPage.getByLabel(/^Name/)).not.toHaveAttribute(
    "aria-invalid",
    "true"
  );
}

/** Fix both answers and send: the form says it was sent. */
async function fixAndSend(visitorPage: Page) {
  await visitorPage.getByRole("checkbox", { name: "Monday" }).check();
  await visitorPage
    .getByRole("textbox", { name: "Something else" })
    .fill("Support");
  await visitorPage.getByRole("button", { name: "Submit" }).click();
  await expect(visitorPage).toHaveURL(/#form-redraw-sent$/, {
    timeout: 30_000,
  });
  await expect(visitorPage.getByText("Thanks.")).toBeVisible();
}

/** A name with markup in it, which must come back as text. */
const MARKED_UP = 'Ada "><img src=x onerror=alert(1)><script>alert(2)</script>';

test.describe("a Forms form refused on its page", () => {
  test("with JavaScript off, comes back with every refusal and every answer", async ({
    page,
    browser,
    baseURL,
  }) => {
    // The first visit to each route compiles it in the dev server.
    test.slow();
    const { slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      false
    );
    try {
      await visitorPage.goto(`/${slug}`);
      await expect(visitorPage.getByLabel(/^Name/)).toBeVisible({
        timeout: 30_000,
      });
      // Before any send: no summary, and no reason in sight.
      // Hidden or not: the page holds no summary at all.
      await expect(visitorPage.locator("[data-nx-form-problems]")).toHaveCount(
        0
      );

      await sendWithTwoRefusals(visitorPage, MARKED_UP);
      // The page answered the post with itself, at the summary.
      await expect(visitorPage).toHaveURL(
        new RegExp(`/${slug}#form-redraw-invalid$`)
      );
      await expectTwoRefusals(visitorPage, MARKED_UP);
      // The markup came back as the field's text, never as elements.
      await expect(visitorPage.locator("form img")).toHaveCount(0);

      await fixAndSend(visitorPage);

      // The page itself holds no one's answers: nothing was kept.
      await visitorPage.goto(`/${slug}`);
      await expect(visitorPage.getByLabel(/^Name/)).toHaveValue("");
      // Hidden or not: the page holds no summary at all.
      await expect(visitorPage.locator("[data-nx-form-problems]")).toHaveCount(
        0
      );
    } finally {
      await context.close();
    }
  });

  test("with JavaScript on, is drawn again in place, then sent", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.slow();
    const { slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      true
    );
    try {
      await visitorPage.goto(`/${slug}`);
      await expect(visitorPage.getByLabel(/^Name/)).toBeVisible({
        timeout: 30_000,
      });
      // Past the browser's and the page script's own checks: these answers
      // are the server's to refuse.
      await visitorPage
        .locator('form:has([data-nx-form-result="sent"])')
        .evaluate(form => {
          (form as HTMLFormElement).noValidate = true;
        });
      let loads = 0;
      visitorPage.on("load", () => {
        loads += 1;
      });

      await sendWithTwoRefusals(visitorPage, "Ada");
      await expectTwoRefusals(visitorPage, "Ada");
      // Drawn in place: no page was loaded for it.
      expect(loads).toBe(0);
      await expect(visitorPage).toHaveURL(new RegExp(`/${slug}$`));

      await fixAndSend(visitorPage);
    } finally {
      await context.close();
    }
  });

  test("loads its client part only on a page drawing such a form", async ({
    page,
  }) => {
    test.slow();
    const { slug } = await seed(page);
    const stamp = stampOf();
    const plain = `no-form-${stamp}`;
    const created = await page.request.post(
      `${API}/collections/pages/entries`,
      {
        data: {
          title: `No form ${stamp}`,
          slug: plain,
          status: "published",
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "words",
                type: "core/heading",
                version: 1,
                props: { text: `No form ${stamp}`, level: "h2" },
              },
            ],
          },
        },
      }
    );
    expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);

    // The form's client part, by the export it draws the form with. A
    // production build names a client module by a number, not its path, so
    // the export's name is what both builds write the same.
    const formPart = (reference: string) => reference.endsWith("#SendingForm");
    const onForm = await clientReferencesOf(page, `/${slug}`);
    // The control: the read finds the form's own part where it is drawn.
    expect(onForm.some(formPart)).toBe(true);
    const withoutForm = await clientReferencesOf(page, `/${plain}`);
    expect(withoutForm.length).toBeGreaterThan(0);
    expect(withoutForm.filter(formPart)).toEqual([]);
  });
});
