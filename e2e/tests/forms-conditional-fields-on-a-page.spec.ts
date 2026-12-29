/**
 * A Forms form's conditional fields on a page builder page, in a real
 * browser with the real Form block.
 *
 * The plugin's own tests judge the page script in jsdom, on markup they draw
 * themselves, with a stand-in for the style sheet. What only a browser can
 * say is that it works together on a page: the Form block draws the form,
 * the plugin's module judges its conditions as the visitor answers, the
 * browser holds the send, and the server keeps what was sent.
 *
 * An order is picked up or delivered: the shipping fields show only for a
 * delivery, starred where required; an empty required one holds the send
 * while it shows; and a shipping answer typed and then hidden by choosing
 * pickup is not in the kept submission.
 *
 * Black box like the rest of `e2e/`: no product code is imported.
 *
 * @module forms-conditional-fields-on-a-page.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { includingHidden, test } from "./support/test";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";

const forDelivery = {
  enabled: true,
  action: "show",
  operator: "AND",
  conditions: [{ field: "method", comparison: "equals", value: "delivery" }],
};

/** A published order form and a published page placing it: its id, slug. */
async function seed(page: Page): Promise<{ formId: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Order ${stamp}`,
      slug: `order-${stamp}`,
      status: "published",
      fields: [
        {
          type: "radio",
          name: "method",
          label: "How you get it",
          required: true,
          defaultValue: "pickup",
          options: [
            { value: "pickup", label: "Pick up" },
            { value: "delivery", label: "Delivery" },
          ],
        },
        { type: "text", name: "name", label: "Your name", required: true },
        {
          type: "text",
          name: "street",
          label: "Street",
          required: true,
          conditionalLogic: forDelivery,
        },
        {
          type: "text",
          name: "city",
          label: "City",
          required: true,
          conditionalLogic: forDelivery,
        },
        {
          type: "text",
          name: "phone",
          label: "Phone for the driver",
          conditionalLogic: forDelivery,
        },
      ],
      settings: {
        confirmationType: "message",
        successMessage: `Thanks ${stamp}, your order is in.`,
      },
    },
  });
  expect(form.ok(), `seeding the form: ${form.status()}`).toBe(true);
  const formId = String(
    ((await form.json()) as { item: { id: string } }).item.id
  );
  made.add(formId);

  const slug = `order-page-${stamp}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Order page ${stamp}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "order",
            type: "core/form",
            version: 2,
            props: { form: { provider: "forms", ref: formId } },
          },
        ],
      },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  return { formId, slug };
}

/** The submissions kept for `formId`. */
async function submissions(page: Page, formId: string) {
  const read = await page.request.get(
    `${API}/collections/form-submissions/entries?where[form][equals]=${formId}&limit=10`
  );
  expect(read.ok()).toBe(true);
  return ((await read.json()) as { items: { data: Record<string, unknown> }[] })
    .items;
}

/** What the page draws after a control's label: its star, or `none`. */
const starOf = (control: Locator): Promise<string> =>
  control.evaluate(
    element =>
      getComputedStyle(
        (element as HTMLInputElement).labels?.[0] ?? element,
        "::after"
      ).content
  );

test("an order form's shipping fields show, hide and are asked for as the visitor answers", async ({
  page,
  browser,
  baseURL,
}) => {
  // The published page's first load compiles on a cold dev server, which
  // took most of two minutes on a small laptop.
  test.setTimeout(180_000);
  const { formId, slug } = await seed(page);
  // A visitor, signed in to nothing, with JavaScript on.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  const visitor = await context.newPage();
  try {
    await visitor.goto(`/${slug}`);
    // The shipping fields, found hidden as well as shown: the page's own
    // label locators find shown elements only (`support/visible`).
    const drawn = includingHidden(visitor);
    const street = drawn.getByLabel("Street");
    const city = drawn.getByLabel("City");
    const phone = drawn.getByLabel("Phone for the driver");
    const shipping = [street, city, phone];
    const send = visitor.getByRole("button", { name: "Submit" });

    // Pickup, the default: the shipping fields are drawn, and hidden whole.
    await expect(visitor.getByLabel("Your name")).toBeVisible();
    for (const field of shipping) {
      await expect(field).toHaveCount(1);
      await expect(field).toBeHidden();
    }

    // Delivery: they show, the required ones starred, the phone not.
    await visitor.getByLabel("Delivery").check();
    for (const field of shipping) await expect(field).toBeVisible();
    expect(await starOf(street)).toContain("*");
    expect(await starOf(city)).toContain("*");
    expect(await starOf(phone)).toBe("none");

    // An empty required shipping field holds the send while it shows.
    await visitor.getByLabel("Your name").fill("Ada");
    await send.click();
    await expect(visitor).toHaveURL(new RegExp(`/${slug}$`));
    await expect(visitor.locator('input[name="street"]:invalid')).toHaveCount(
      1
    );
    expect(await submissions(page, formId)).toHaveLength(0);

    // A shipping answer typed, then hidden by choosing pickup: the send goes,
    // and the answer it can no longer take back is not kept.
    await street.fill("1 Long Road");
    await city.fill("Leeds");
    await visitor.getByLabel("Pick up").check();
    for (const field of shipping) await expect(field).toBeHidden();
    // Must-be-found: the typed answers are still in the form as it is sent.
    await expect(street).toHaveValue("1 Long Road");
    await expect(city).toHaveValue("Leeds");
    await send.click();
    await expect(visitor).toHaveURL(/#form-order-sent$/);
    await expect(visitor.locator("#form-order-sent:visible")).toContainText(
      "your order is in."
    );
    const kept = await submissions(page, formId);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.data).toMatchObject({ method: "pickup", name: "Ada" });
    expect(kept[0]?.data).not.toHaveProperty("street");
    expect(kept[0]?.data).not.toHaveProperty("city");
  } finally {
    await context.close();
  }
});
