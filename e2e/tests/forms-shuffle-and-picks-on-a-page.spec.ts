/**
 * A Forms set of checkboxes on a published page that shuffles its choices,
 * one kept in place last, and asks for 2 to 3 picks. With JavaScript on, the
 * list is put in a new order, the kept choice where it is stored, without
 * showing the stored one first and without disturbing the page's hydration, and the browser holds a send until the count fits. With
 * JavaScript off, the list is in the stored order and in sight, and a
 * refused count comes back beside the field. Clicking a label and ticking
 * by keyboard work on the shuffled list.
 *
 * Seeded through the admin API, as `forms-choice-extras-on-a-page.spec.ts`
 * seeds its form and page. Black box like the rest of `e2e/`.
 *
 * @module forms-shuffle-and-picks-on-a-page.spec
 */
import { expect, type Browser, type Page } from "@playwright/test";

import { test } from "./support/test";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";
const STORED = ["ham", "egg", "kale", "corn", "leek", "beet"];
/** Kept in place: last of the stored choices, above Other, for every visitor. */
const KEPT = "beet";

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

async function seed(page: Page): Promise<{ slug: string }> {
  const stamp = stampOf();
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Toppings ${stamp}`,
      slug: `toppings-${stamp}`,
      status: "published",
      fields: [
        {
          type: "select",
          name: "toppings",
          label: "Toppings",
          allowMultiple: true,
          shuffleChoices: true,
          choiceLimits: { min: 2, max: 3 },
          otherChoice: { label: "Something else" },
          options: STORED.map(value => ({
            label: value,
            value,
            ...(value === KEPT ? { keepInPlace: true } : {}),
          })),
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
  const slug = `toppings-page-${stamp}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Toppings page ${stamp}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "toppings",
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

/** The choices' values as a visitor sees them, top to bottom. */
async function shownOrder(page: Page): Promise<string[]> {
  const boxes = page
    .getByRole("group", { name: /^Toppings/ })
    .getByRole("checkbox");
  const placed = await Promise.all(
    (await boxes.all()).map(async box => ({
      value: (await box.getAttribute("value")) ?? "",
      y: (await box.boundingBox())?.y ?? 0,
    }))
  );
  return placed.sort((a, b) => a.y - b.y).map(each => each.value);
}

/** The list's own opacity, as the page draws it now. */
const listOpacity = (page: Page) =>
  page
    .locator("[data-nx-shuffle]")
    .evaluate(list => getComputedStyle(list).opacity);

/** The plugin's page module, by the address it is served at. */
const MODULE = /\/page-forms\/bot-check\.js/;

test.describe("a shuffled set of checkboxes asking for 2 to 3 picks", () => {
  test("with JavaScript on: a new order, never the stored one first, and the count held", async ({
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
    const errors: string[] = [];
    visitorPage.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    visitorPage.on("pageerror", error => errors.push(error.message));
    try {
      // The module held back, so the list can be read before it has run.
      let release = () => {};
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      await visitorPage.route(MODULE, async route => {
        try {
          await held;
          await route.continue();
        } catch {
          // The page closed while the module was held.
        }
      });
      // Not waiting for the page's load, which waits for the held module.
      await visitorPage.goto(`/${slug}`, { waitUntil: "domcontentloaded" });
      await expect(visitorPage.locator("[data-nx-shuffle]")).toBeAttached({
        timeout: 30_000,
      });
      // Not yet ordered: out of sight, so the stored order never shows.
      expect(await listOpacity(visitorPage)).toBe("0");
      // Never hidden in print, ordered or not.
      await visitorPage.emulateMedia({ media: "print" });
      expect(await listOpacity(visitorPage)).toBe("1");
      await visitorPage.emulateMedia({ media: "screen" });
      release();
      await expect.poll(() => listOpacity(visitorPage)).toBe("1");

      const order = await shownOrder(visitorPage);
      // Must-be-found: every choice once, the kept one in its place, Other
      // last.
      expect([...order].sort()).toEqual([...STORED, "__other"].sort());
      expect(order.at(-2)).toBe(KEPT);
      expect(order.at(-1)).toBe("__other");

      // The rule is said under the label.
      await expect(visitorPage.getByText("Choose 2 to 3.")).toBeVisible();

      // Clicking a label ticks its box; the keyboard ticks the focused one,
      // and Tab moves in the order shown.
      const first = order[0] ?? "";
      await visitorPage
        .getByRole("group", { name: /^Toppings/ })
        .getByText(first, { exact: true })
        .click();
      await expect(
        visitorPage.locator(`input[value="${first}"]`)
      ).toBeChecked();
      await visitorPage.keyboard.press("Tab");
      await expect(
        visitorPage.locator(`input[value="${order[1] ?? ""}"]`)
      ).toBeFocused();

      // One pick: the browser holds the send, with the rule's words.
      await visitorPage.getByRole("button", { name: "Submit" }).click();
      await expect(visitorPage).toHaveURL(new RegExp(`/${slug}$`));
      expect(
        await visitorPage
          .getByRole("group", { name: /^Toppings/ })
          .getByRole("checkbox")
          .first()
          .evaluate(box => (box as HTMLInputElement).validationMessage)
      ).toBe("Please choose 2 to 3.");

      // No hydration complaint, nor any other error, from the page.
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("shows the order differently to different visitors, the kept choice always in place", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.slow();
    const { slug } = await seed(page);
    const orders = new Set<string>();
    // Five choices move: four visits all in one order is a 1 in 1,728,000
    // chance.
    for (let visit = 0; visit < 4; visit += 1) {
      const { context, page: visitorPage } = await visitor(
        browser,
        baseURL,
        true
      );
      try {
        await visitorPage.goto(`/${slug}`);
        await expect
          .poll(() => listOpacity(visitorPage), {
            timeout: 30_000,
          })
          .toBe("1");
        const order = await shownOrder(visitorPage);
        expect(order.at(-2)).toBe(KEPT);
        expect(order.at(-1)).toBe("__other");
        orders.add(order.join(","));
      } finally {
        await context.close();
      }
    }
    expect(orders.size).toBeGreaterThan(1);
  });

  test("with the module blocked: shown after a moment, in the stored order", async ({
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
      await visitorPage.route(MODULE, route => route.abort());
      await visitorPage.goto(`/${slug}`);
      await expect
        .poll(() => listOpacity(visitorPage), {
          timeout: 30_000,
        })
        .toBe("1");
      expect(await shownOrder(visitorPage)).toEqual([...STORED, "__other"]);
    } finally {
      await context.close();
    }
  });

  test("with JavaScript off: in the stored order, in sight, and a refused count said beside the field", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.slow();
    const { slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(
      browser,
      baseURL,
      false
    );
    try {
      await visitorPage.goto(`/${slug}`);
      await expect(
        visitorPage.getByRole("group", { name: /^Toppings/ })
      ).toBeVisible({ timeout: 30_000 });
      expect(await listOpacity(visitorPage)).toBe("1");
      expect(await shownOrder(visitorPage)).toEqual([...STORED, "__other"]);

      await visitorPage.locator('input[value="ham"]').check();
      await visitorPage.getByRole("button", { name: "Submit" }).click();
      // The page answers the post with itself, the refusal summary focused
      // and the field's reason beside it.
      await expect(visitorPage).toHaveURL(/#form-toppings-invalid$/);
      const summary = visitorPage.locator("#form-toppings-invalid:visible");
      await expect(summary.getByRole("link")).toHaveText([/^Toppings: /]);
      await expect(summary).toBeFocused();
      const reason = visitorPage
        .getByRole("group", { name: /^Toppings/ })
        .locator("[data-nx-form-refused]");
      await expect(reason).toBeVisible();
      // The one pick the visitor made is still ticked.
      await expect(visitorPage.locator('input[value="ham"]')).toBeChecked();
    } finally {
      await context.close();
    }
  });
});
