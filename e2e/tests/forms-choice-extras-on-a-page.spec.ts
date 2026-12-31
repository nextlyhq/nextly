/**
 * A Forms radio list with image choices, an "Other" choice and a two-column
 * layout, placed on a published page: all three draw with JavaScript off,
 * and an Other answer sent from the page is kept as what the visitor typed.
 *
 * Seeded through the admin API, as `forms-width-on-a-page.spec.ts` seeds its
 * form and page. Black box like the rest of `e2e/`: no product code is
 * imported.
 *
 * @module forms-choice-extras-on-a-page.spec
 */
import { expect, type Browser, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { uploadImage } from "./support/media-upload";
import { test } from "./support/test";
import { deleteFormsAfterThisFile } from "./support/made-forms";

// The forms this file makes go when it ends (`support/made-forms`).
const made = deleteFormsAfterThisFile();

const API = "/admin/api";

const stampOf = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

/** The form and the page it is placed on: the form's id and the page's slug. */
async function seed(
  page: Page
): Promise<{ formId: string; slug: string; imageName: string }> {
  const stamp = stampOf();
  const image = await uploadImage(page.request, stamp);
  const form = await page.request.post(`${API}/collections/forms/entries`, {
    data: {
      name: `Choices ${stamp}`,
      slug: `choices-${stamp}`,
      status: "published",
      fields: [
        {
          type: "radio",
          name: "colour",
          label: "Colour",
          required: true,
          choicePictures: "images",
          choiceLayout: "2-columns",
          otherChoice: { label: "Something else" },
          options: [
            { label: "Red", value: "red", image: image.id },
            { label: "Blue", value: "blue", image: image.id },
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
  made.add(formId);
  const slug = `choices-page-${stamp}`;
  const created = await page.request.post(`${API}/collections/pages/entries`, {
    data: {
      title: `Choices page ${stamp}`,
      slug,
      status: "published",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "choices",
            type: "core/form",
            version: 2,
            props: { form: { provider: "forms", ref: formId } },
          },
        ],
      },
    },
  });
  expect(created.ok(), `seeding the page: ${created.status()}`).toBe(true);
  // The name `uploadImage` gives the file, as the library lists it.
  return { formId, slug, imageName: `canvas-${stamp}.png` };
}

/** A visitor signed in to nothing, in a wide window: JavaScript off, unless asked. */
async function visitor(
  browser: Browser,
  baseURL: string | undefined,
  options: { javaScriptEnabled?: boolean; colorScheme?: "light" | "dark" } = {}
) {
  const context = await browser.newContext({
    javaScriptEnabled: options.javaScriptEnabled ?? false,
    colorScheme: options.colorScheme ?? "light",
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1280, height: 900 },
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  return { context, page: await context.newPage() };
}

test.describe("a Forms choice field's extras on a published page", () => {
  test("draws image choices in two columns with an Other box, and keeps an Other answer as typed", async ({
    page,
    browser,
    baseURL,
  }) => {
    // The first visit to each route compiles it in the dev server.
    test.slow();
    const { formId, slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(browser, baseURL);
    try {
      await visitorPage.goto(`/${slug}`);
      const red = visitorPage.getByRole("radio", { name: "Red" });
      const blue = visitorPage.getByRole("radio", { name: "Blue" });
      await expect(red).toBeVisible({ timeout: 30_000 });

      // Images: each choice's card draws its image, as decoration.
      await expect(
        visitorPage.locator("[data-nx-choice-card] img[alt='']")
      ).toHaveCount(2);

      // Two columns: Red and Blue side by side on one row.
      const redBox = await red.boundingBox();
      const blueBox = await blue.boundingBox();
      expect(redBox && blueBox, "both choices are drawn").toBeTruthy();
      if (redBox && blueBox) {
        expect(Math.abs(redBox.y - blueBox.y)).toBeLessThan(2);
        expect(blueBox.x).toBeGreaterThan(redBox.x);
      }

      // Other: its box is always shown, named by the choice's words.
      const other = visitorPage.getByRole("radio", { name: "Something else" });
      await expect(other).toBeVisible();
      const box = visitorPage.getByRole("textbox", { name: "Something else" });
      await expect(box).toBeVisible();

      await other.check();
      await box.fill("Green");
      await visitorPage.getByRole("button", { name: "Submit" }).click();
      await expect(visitorPage.getByText("Thanks.")).toBeVisible({
        timeout: 30_000,
      });

      const read = await page.request.get(
        `${API}/collections/form-submissions/entries?where[form][equals]=${formId}&limit=10`
      );
      expect(read.ok()).toBe(true);
      const { items } = (await read.json()) as {
        items: { data: Record<string, unknown> }[];
      };
      expect(items).toHaveLength(1);
      expect(items[0]?.data).toMatchObject({ colour: "Green" });
    } finally {
      await context.close();
    }
  });
});

/** A colour's relative luminance, as WCAG defines it. */
function luminance([r, g, b]: number[]): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(r ?? 0) +
    0.7152 * channel(g ?? 0) +
    0.0722 * channel(b ?? 0)
  );
}

/** The contrast between two `rgb(…)` colours. */
function contrast(one: string, other: string): number {
  const parse = (colour: string) =>
    (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const [high, low] = [luminance(parse(one)), luminance(parse(other))].sort(
    (a, b) => b - a
  );
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`a picture card's border and focus ring read on the ${colorScheme} page`, async ({
    page,
    browser,
    baseURL,
  }) => {
    test.slow();
    const { slug } = await seed(page);
    const { context, page: visitorPage } = await visitor(browser, baseURL, {
      javaScriptEnabled: true,
      colorScheme,
    });
    try {
      await visitorPage.goto(`/${slug}`);
      const card = visitorPage.locator("[data-nx-choice-card]").first();
      await expect(card).toBeVisible({ timeout: 30_000 });
      const read = () =>
        card.evaluate(element => {
          const style = getComputedStyle(element);
          // The ground the card sits on: the first painted ancestor's.
          let ground = "rgb(255, 255, 255)";
          for (
            let at = element.parentElement;
            at !== null;
            at = at.parentElement
          ) {
            const fill = getComputedStyle(at).backgroundColor;
            if (fill !== "rgba(0, 0, 0, 0)" && fill !== "transparent") {
              ground = fill;
              break;
            }
          }
          return {
            border: style.borderTopColor,
            ground,
            outline: style.outlineStyle,
            outlineColour: style.outlineColor,
          };
        });
      const resting = await read();
      // WCAG 2.2 SC 1.4.11: the card's edge clears 3:1 on its ground.
      expect(
        contrast(resting.border, resting.ground),
        `border ${resting.border} on ${resting.ground}`
      ).toBeGreaterThanOrEqual(3);
      expect(resting.outline).toBe("none");

      // Reached by keyboard, the card draws a ring that reads on its ground.
      await visitorPage.getByRole("radio", { name: "Red" }).focus();
      await visitorPage.keyboard.press("ArrowRight");
      await visitorPage.keyboard.press("ArrowLeft");
      const focused = await read();
      expect(focused.outline).toBe("solid");
      expect(
        contrast(focused.outlineColour, focused.ground),
        `ring ${focused.outlineColour} on ${focused.ground}`
      ).toBeGreaterThanOrEqual(3);
    } finally {
      await context.close();
    }
  });
}

test("lists the form under its choice image's Used in, and says so before the image is deleted", async ({
  page,
}) => {
  test.slow();
  const { imageName } = await seed(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, "/media", "light");
  await page.getByRole("button", { name: "Grid view" }).click();
  await page
    .getByRole("button", { name: new RegExp(`^${imageName}`) })
    .first()
    .click();
  const panel = page.getByRole("complementary", { name: "Media details" });
  // The form using it, which only its fields' declaration can say, named.
  await expect(panel.getByRole("heading", { name: /Used in/ })).toHaveText(
    "Used in 1",
    { timeout: 30_000 }
  );
  await expect(panel.getByText(/can't open/)).toHaveCount(0);
  await panel.getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("It's used in 1 place");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
});
