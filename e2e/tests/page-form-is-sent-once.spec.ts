/**
 * A form on a published page whose answer is slow: however often a visitor
 * presses its button meanwhile, one entry is kept, and the page shows that
 * it is being sent. Its answer ends that: a refused form, put right, goes at
 * the next press. Another form on the page is sent on its own.
 *
 * Seeded through the admin API, as `forms-refused-on-the-page.spec.ts` seeds
 * its form and page. The page's own posts are held in the browser, so the
 * slow answer is as slow as a test needs. Black box like the rest of `e2e/`:
 * no product code is imported.
 *
 * @module page-form-is-sent-once.spec
 */
import {
  expect,
  type Browser,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";

import { deleteFormsAfterThisFile } from "./support/made-forms";
import { test } from "./support/test";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

/** A form asking for a name and at least one day, which only the server checks. */
async function seedForm(page: Page, button: string): Promise<string> {
  const stamp = stampOf();
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Once ${stamp}`,
      slug: `once-${stamp}`,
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
      ],
      settings: {
        confirmationType: "message",
        successMessage: "Thanks.",
        submitButtonText: button,
      },
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const id = String(((await form.json()) as { item: { id: string } }).item.id);
  made.add(id);
  return id;
}

/** A published page drawing `forms`, by the id of each one's block. */
async function seedPage(
  page: Page,
  forms: Readonly<Record<string, string>>
): Promise<string> {
  const slug = `once-page-${stampOf()}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: slug,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: Object.entries(forms).map(([id, ref]) => ({
          id,
          type: "core/form",
          version: 2,
          props: { form: { provider: "forms", ref } },
        })),
      },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  return slug;
}

/** How many entries `formId` has. */
async function entriesOf(page: Page, formId: string): Promise<number> {
  const found = await page.request.get(
    `${API}/collections/form-submissions/entries?where[form][equals]=${formId}&limit=10`
  );
  expect(found.ok(), `reading the entries: ${found.status()}`).toBe(true);
  return ((await found.json()) as { items: unknown[] }).items.length;
}

/** Holds the page's own posts until `letGo`, and counts them. */
async function slowAnswers(visitorPage: Page, slug: string) {
  let held: Route[] = [];
  const posts = { count: 0 };
  await visitorPage.route(`**/${slug}`, async route => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.count += 1;
    held.push(route);
  });
  return {
    posts,
    letGo: async () => {
      const going = held;
      held = [];
      for (const route of going) await route.continue();
    },
  };
}

/** A visitor signed in to nothing, on the page at `slug`. */
async function visit(
  browser: Browser,
  baseURL: string | undefined,
  slug: string
) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1280, height: 1200 },
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  const visitorPage = await context.newPage();
  await visitorPage.goto(`/${slug}`);
  // The form's script has run once the form says a script sends it.
  await expect(
    visitorPage.locator('input[name="_script"]').first()
  ).toHaveCount(1, { timeout: 30_000 });
  return { context, visitorPage };
}

/** The form drawn with `button` on its button, and its parts. */
function formWith(visitorPage: Page, button: string) {
  const press: Locator = visitorPage.getByRole("button", { name: button });
  const form = visitorPage.locator("form").filter({ has: press });
  return { form, press };
}

test.describe("a form on a page whose answer is slow", () => {
  test("keeps one entry however often it is pressed, and shows that it is being sent", async ({
    page,
    browser,
    baseURL,
  }) => {
    // The first visit to each route compiles it in the dev server.
    test.slow();
    const formId = await seedForm(page, "Send it");
    const slug = await seedPage(page, { once: formId });
    const { context, visitorPage } = await visit(browser, baseURL, slug);
    try {
      const { posts, letGo } = await slowAnswers(visitorPage, slug);
      const { form, press } = formWith(visitorPage, "Send it");
      const still = await press.evaluate(
        button => getComputedStyle(button).animationName
      );
      expect(still).toBe("none");

      // Refused first: a day is missing, which the server alone checks.
      await form.getByLabel(/^Name/).fill("Ada");
      await form.evaluate(element => {
        (element as HTMLFormElement).noValidate = true;
      });
      await press.dblclick();
      await expect(form).toHaveAttribute("aria-busy", "true");
      await expect(press).toHaveAttribute("aria-disabled", "true");
      await expect(press).toBeFocused();
      expect(
        await press.evaluate(button => getComputedStyle(button).animationName)
      ).toBe("nx-form-sending");
      expect(posts.count).toBe(1);
      await letGo();
      // The visible one: Next.js can keep a page left behind in the document, hidden.
      await expect(
        visitorPage.locator("#form-once-invalid:visible")
      ).toBeFocused({ timeout: 30_000 });
      await expect(form).not.toHaveAttribute("aria-busy", "true");
      expect(await entriesOf(page, formId)).toBe(0);

      // Put right, it goes at the first press; the presses after it don't.
      await form.getByRole("checkbox", { name: "Monday" }).check();
      await press.dblclick();
      await press.focus();
      await visitorPage.keyboard.press("Enter");
      await expect.poll(() => posts.count).toBe(2);
      await letGo();
      await expect(visitorPage).toHaveURL(/#form-once-sent$/, {
        timeout: 30_000,
      });
      expect(posts.count).toBe(2);
      expect(await entriesOf(page, formId)).toBe(1);
    } finally {
      await context.close();
    }
  });

  test("holds back no other form of the page", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.slow();
    const firstId = await seedForm(page, "Send the first");
    const secondId = await seedForm(page, "Send the second");
    const slug = await seedPage(page, { first: firstId, second: secondId });
    const { context, visitorPage } = await visit(browser, baseURL, slug);
    try {
      const { posts, letGo } = await slowAnswers(visitorPage, slug);
      for (const button of ["Send the first", "Send the second"]) {
        const { form, press } = formWith(visitorPage, button);
        await form.getByLabel(/^Name/).fill("Ada");
        await form.getByRole("checkbox", { name: "Monday" }).check();
        await press.dblclick();
        await expect(form).toHaveAttribute("aria-busy", "true");
      }
      // Next.js sends a page's posts one after another.
      await expect
        .poll(
          async () => {
            await letGo();
            return [
              await entriesOf(page, firstId),
              await entriesOf(page, secondId),
            ];
          },
          { timeout: 60_000 }
        )
        .toEqual([1, 1]);
      expect(posts.count).toBe(2);
    } finally {
      await context.close();
    }
  });
});
