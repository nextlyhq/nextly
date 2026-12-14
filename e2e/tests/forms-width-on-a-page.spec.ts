/**
 * A Forms form whose Full name and Email are set to 50%, placed on a page
 * builder page: on the published page the two sit side by side in a wide
 * window and one under another in a phone-sized one, with Message across
 * the form under them either way.
 *
 * The width reaches the page through the form provider's description of each
 * field; the page builder reads no Forms setting. The form and the page are
 * seeded through the admin API, as `forms-plugin-on-a-page.spec.ts` seeds
 * them.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module forms-width-on-a-page.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { test } from "./support/test";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

/** A published form with two half-width fields and a full-width one, placed on a published page: its slug. */
async function seed(page: Page): Promise<string> {
  const stamp = stampOf();
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Widths ${stamp}`,
      slug: `widths-${stamp}`,
      status: "published",
      fields: [
        {
          type: "text",
          name: "fullName",
          label: "Full name",
          admin: { width: "50%" },
        },
        {
          type: "email",
          name: "email",
          label: "Email",
          admin: { width: "50%" },
        },
        { type: "textarea", name: "message", label: "Message" },
      ],
      settings: { confirmationType: "message", successMessage: "Thanks." },
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const formId = String(
    ((await form.json()) as { item: { id: string } }).item.id
  );
  made.add(formId);
  const slug = `widths-page-${stamp}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Widths page ${stamp}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "widths",
            type: "core/form",
            version: 2,
            props: { form: { provider: "forms", ref: formId } },
          },
        ],
      },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  return slug;
}

/** Where a control is drawn. */
async function box(control: Locator) {
  const found = await control.boundingBox();
  expect(found, "the control is drawn").not.toBeNull();
  return found as NonNullable<typeof found>;
}

/** The page's three controls, as a visitor finds them. */
function controls(visitorPage: Page) {
  return {
    name: visitorPage.locator('input[name="fullName"]'),
    email: visitorPage.locator('input[name="email"]'),
    message: visitorPage.locator('textarea[name="message"]'),
  };
}

test.describe("a Forms form's widths on a published page", () => {
  test("sits two 50% fields side by side at 1440 px, and stacks them at 390 px", async ({
    page,
    browser,
    baseURL,
  }) => {
    const slug = await seed(page);
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 1440, height: 900 },
      ...(baseURL === undefined ? {} : { baseURL }),
    });
    try {
      const visitorPage = await context.newPage();
      await visitorPage.goto(`/${slug}`);
      const wide = controls(visitorPage);
      await expect(wide.name).toBeVisible();

      // Side by side: one row, Full name to the left of Email.
      let name = await box(wide.name);
      let email = await box(wide.email);
      let message = await box(wide.message);
      expect(Math.abs(name.y - email.y)).toBeLessThan(2);
      expect(email.x).toBeGreaterThanOrEqual(name.x + name.width);
      // Message under them, across both.
      expect(message.y).toBeGreaterThan(name.y + name.height);
      expect(message.width).toBeGreaterThan(name.width + email.width);

      // A phone: the form is narrower than 640 px, so one under another.
      await visitorPage.setViewportSize({ width: 390, height: 844 });
      await expect(async () => {
        name = await box(wide.name);
        email = await box(wide.email);
        expect(email.y).toBeGreaterThanOrEqual(name.y + name.height);
      }).toPass();
      message = await box(wide.message);
      expect(Math.abs(name.x - email.x)).toBeLessThan(2);
      expect(Math.abs(name.width - email.width)).toBeLessThan(2);
      expect(message.y).toBeGreaterThan(email.y + email.height);
    } finally {
      await context.close();
    }
  });
});
