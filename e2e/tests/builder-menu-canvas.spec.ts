/**
 * A Menu edited on the canvas, in the real editor:
 *
 * - a click on a link selects the Menu and opens that link's row in
 *   Content › Links; a double-click edits its label in place, Enter keeps it,
 *   and one Undo takes it back;
 * - the row of a link with sub-links, open, shows its dropdown open on the
 *   canvas, and closed, closes it;
 * - "Show ☰ menu on" offers the site's screen sizes, "Tablet and smaller"
 *   chosen; at Mobile the canvas shows "☰ Menu" and the panel offers
 *   "Preview: Closed · Open", whose Open shows the phone menu on the canvas
 *   only: the live page at a phone's width starts closed;
 * - Layers shows the Menu as one row, "Menu · 5 links".
 *
 * Each test makes its own pages, named uniquely, so no lock is needed.
 *
 * @module tests/builder-menu-canvas.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { clickBlock, openLayers, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

/** A word no other test's pages hold. */
function stamp(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

async function createPage(
  request: APIRequestContext,
  title: string,
  slug: string,
  nodes: unknown[] = []
): Promise<string> {
  const created = await request.post(ENTRIES, {
    data: {
      title,
      slug,
      status: "published",
      content: { formatVersion: 1, kind: "page", nodes },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** A page holding a Menu of five links, the third with two sub-links. */
async function menuPage(
  request: APIRequestContext,
  more: Record<string, unknown> = {}
): Promise<{ id: string; slug: string; ids: Record<string, string> }> {
  const word = stamp();
  const ids: Record<string, string> = {};
  for (const name of [
    "About",
    "Services",
    "Repairs",
    "Parts",
    "Blog",
    "Contact",
  ]) {
    ids[name] = await createPage(
      request,
      `${name} ${word}`,
      `${name.toLowerCase()}-${word}`
    );
  }
  const pick = (id: string, name: string) => ({
    id,
    label: name,
    entryCollection: "pages",
    entryId: ids[name],
  });
  const slug = `menu-${word}`;
  const id = await createPage(request, `Menu ${word}`, slug, [
    {
      id: "nav",
      type: "core/menu",
      version: 1,
      props: {
        ...more,
        links: [
          { id: "home", label: "Home", href: "/" },
          pick("about", "About"),
          {
            ...pick("services", "Services"),
            children: [pick("repairs", "Repairs"), pick("parts", "Parts")],
          },
          pick("blog", "Blog"),
          pick("contact", "Contact"),
        ],
      },
    },
  ]);
  return { id, slug, ids };
}

async function openBuilder(
  page: Page,
  id: string,
  theme: "light" | "dark" = "light"
): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(
    page,
    `/collections/pages/${id}/builder?field=content`,
    theme
  );
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  await expect(canvasFrame(page).locator(".nx-canvas").first()).toBeVisible({
    timeout: 60_000,
  });
}

/** A link's label on the canvas, by its link. */
function linkOnCanvas(page: Page, id: string) {
  return canvasFrame(page).locator(`[data-nx-prop="links#${id}"]`);
}

/** A link's row in Content › Links. */
function row(page: Page, id: string) {
  return page.locator(
    `[data-content-control="menu-links"] [data-setting-item="${id}"]`
  );
}

/** The Menu's Phone menu section in the right panel, opened. */
async function openPhoneMenu(page: Page): Promise<void> {
  const section = page.getByRole("button", { name: "Phone menu", exact: true });
  if ((await section.getAttribute("aria-expanded")) !== "true") {
    await section.click();
  }
}

function devices(page: Page) {
  return page.getByRole("radiogroup", { name: "Device" });
}

test.describe("a Menu edited on the canvas", () => {
  test.describe.configure({ timeout: 240_000 });

  test("a click on a link opens its row; a double-click edits its label in place, one Undo", async ({
    page,
  }) => {
    const { id } = await menuPage(page.request);
    await openBuilder(page, id);
    await linkOnCanvas(page, "about").click();
    await expect.poll(() => selection(page)).toEqual(["nav"]);
    await expect(row(page, "about")).toHaveAttribute("data-open", "");
    await expect(row(page, "about").getByLabel("Label")).toBeVisible();
    // Opened with focus left on the canvas, where the author clicked.
    await expect(row(page, "about").getByLabel("Label")).not.toBeFocused();

    await linkOnCanvas(page, "blog").dblclick();
    const editing = linkOnCanvas(page, "blog");
    await expect(editing).toHaveAttribute("contenteditable", "plaintext-only");
    await expect(editing).toBeFocused();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Journal");
    await page.keyboard.press("Enter");
    await expect(linkOnCanvas(page, "blog")).toHaveText("Journal");
    await expect(linkOnCanvas(page, "blog")).not.toHaveAttribute(
      "contenteditable"
    );
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(linkOnCanvas(page, "blog")).toHaveText("Blog");
    // Its words cleared, the link shows its page's title again.
    await linkOnCanvas(page, "blog").dblclick();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await expect(linkOnCanvas(page, "blog")).toHaveText(/^Blog \w+$/);
  });

  test("the row of a link with sub-links, open, shows its dropdown open on the canvas", async ({
    page,
  }) => {
    const { id } = await menuPage(page.request);
    await openBuilder(page, id);
    await clickBlock(page, "nav");
    const dropdown = linkOnCanvas(page, "services")
      .locator("xpath=ancestor::li[@data-nx-menu-sub][1]")
      .locator("> [data-nx-menu-dropdown]");
    await expect(dropdown).toBeHidden();
    const title = row(page, "services")
      .locator(".nx-form-fields__title")
      .first();
    await title.click();
    await expect(dropdown).toBeVisible();
    await expect(linkOnCanvas(page, "repairs")).toBeVisible();
    await title.click();
    await expect(dropdown).toBeHidden();
  });

  test("Show ☰ menu on offers the site's screen sizes; at Mobile, Preview opens the phone menu on the canvas only", async ({
    page,
  }) => {
    const { id, slug } = await menuPage(page.request);
    await openBuilder(page, id);
    await clickBlock(page, "nav");
    await openPhoneMenu(page);
    const setting = page.getByRole("combobox", { name: "Show ☰ menu on" });
    await setting.scrollIntoViewIfNeeded();
    await expect(setting).toHaveText("Tablet and smaller");
    await setting.click();
    const options = page.getByRole("listbox").getByRole("option");
    await expect(options).toHaveText([
      "Never",
      "Mobile",
      "Tablet and smaller",
      "All screen sizes",
    ]);
    await page.keyboard.press("Escape");
    // The words are the site's screen sizes', never "breakpoint".
    await expect(
      page.locator('[data-content-control="select"]').filter({ has: setting })
    ).not.toContainText(/breakpoint/i);
    // Desktop: the links show, and nothing to preview.
    const preview = page.getByRole("radiogroup", { name: "Preview" });
    await expect(preview).toHaveCount(0);

    await devices(page)
      .getByRole("radio", { name: /^Mobile/ })
      .click();
    const bars = canvasFrame(page).locator("[data-nx-menu-open]");
    await expect(bars).toBeVisible();
    await expect(bars).toHaveText(/Menu/);
    await expect(preview).toBeVisible();
    await expect(
      preview.getByRole("radio", { name: "Closed" })
    ).toHaveAttribute("aria-checked", "true");
    const phonePanel = canvasFrame(page).locator("[data-nx-menu-panel]");
    await expect(phonePanel).toBeHidden();
    await preview.getByRole("radio", { name: "Open" }).click();
    await expect(phonePanel).toBeVisible();
    await expect(
      canvasFrame(page).locator('[data-nx-prop="links#contact"]')
    ).toBeVisible();
    await preview.getByRole("radio", { name: "Closed" }).click();
    await expect(phonePanel).toBeHidden();

    // Left Open, nothing of it is stored: the page's Menu is as it was made,
    // and its live page draws no panel open.
    await preview.getByRole("radio", { name: "Open" }).click();
    await expect(phonePanel).toBeVisible();
    const nodes = await storedPageNodes(page.request, ENTRIES, id);
    expect(Object.keys(nodes[0]?.props ?? {})).toEqual(["links"]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${slug}`);
    await expect(page.getByRole("navigation", { name: "Menu" })).toBeVisible();
    await expect(page.locator("[data-nx-menu-panel]")).toBeHidden();

    // The live page, at a phone's width: ☰, and the panel closed.
    // The live page starts closed: ☰ drawn, its panel shut. A Menu showing
    // ☰ at "All screen sizes", so it shows whatever sizes the site serves.
    const live = await menuPage(page.request, { phoneMenuOn: "always" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${live.slug}`);
    await expect(page.locator("[data-nx-menu-open]")).toBeVisible();
    await expect(page.locator("[data-nx-menu-panel]")).toBeHidden();
  });

  test('Layers shows the Menu as one row, "Menu · 5 links"', async ({
    page,
  }) => {
    const { id } = await menuPage(page.request);
    await openBuilder(page, id);
    await openLayers(page);
    const tree = page.getByRole("tree", { name: "Layers" });
    await expect(tree.getByRole("treeitem")).toHaveCount(1);
    await expect(tree.getByRole("treeitem")).toContainText("Menu · 5 links");
  });

  for (const scheme of ["light", "dark"] as const) {
    for (const device of ["Desktop", "Mobile"] as const) {
      test(`captures the Menu edited on the canvas, ${device}, ${scheme}`, async ({
        browser,
        page: signedIn,
      }, testInfo) => {
        // A fresh context in the scheme, signed in as the suite is.
        const context = await browser.newContext({
          colorScheme: scheme,
          storageState: await signedIn.context().storageState(),
        });
        const page = await context.newPage();
        const { id } = await menuPage(page.request);
        await openBuilder(page, id, scheme);
        await devices(page)
          .getByRole("radio", { name: new RegExp(`^${device}`) })
          .click();
        await clickBlock(page, "nav");
        if (device === "Desktop") {
          await row(page, "services")
            .locator(".nx-form-fields__title")
            .first()
            .click();
        } else {
          await openPhoneMenu(page);
          await page
            .getByRole("radiogroup", { name: "Preview" })
            .getByRole("radio", { name: "Open" })
            .click();
        }
        await page.waitForTimeout(400);
        // Kept where a run asks for its captures to be kept.
        const keep = process.env.NX_E2E_CAPTURES_DIR;
        if (keep !== undefined && keep !== "") {
          await page.screenshot({
            path: `${keep}/menu-canvas-${device.toLowerCase()}-${scheme}.png`,
          });
        }
        await testInfo.attach(`menu-canvas-${device.toLowerCase()}-${scheme}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
        await context.close();
      });
    }
  }
});
