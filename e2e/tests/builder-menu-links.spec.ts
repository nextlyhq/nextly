/**
 * The Menu in the real editor: found in the Add panel, its first question
 * on the canvas, its empty state, and its links edited in Content › Links.
 *
 * - "Menu" is found by "menu", "nav", "navigation", "links" and "header".
 * - Added, it asks "Which pages should this menu link to?", published pages
 *   first; ticking two and "Add links" makes two links, and one Undo takes
 *   the whole Menu away. "Start empty" leaves "No links yet · Add link".
 * - "Add link" opens "Search pages or paste" a link: a page and a pasted
 *   link are each added.
 * - Add, move, edit and remove are each one Undo step.
 * - Two menus left with one name are listed by Page checks.
 *
 * Each test makes its own pages, named uniquely, so no lock is needed.
 *
 * @module tests/builder-menu-links.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { clickBlock, selection, structure } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";

/** A word no other test's pages hold, so a search finds only this test's. */
function stamp(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A page, published or a draft, and its id. */
async function createPage(
  request: APIRequestContext,
  title: string,
  slug: string,
  options: { status?: "draft" | "published"; nodes?: unknown[] } = {}
): Promise<string> {
  const created = await request.post(ENTRIES, {
    data: {
      title,
      slug,
      status: options.status ?? "published",
      content: { formatVersion: 1, kind: "page", nodes: options.nodes ?? [] },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  // The canvas's frame draws the page once its own route has compiled,
  // which in a dev server under load is well after the editor shows.
  await expect(canvasFrame(page).locator(".nx-canvas").first()).toBeVisible({
    timeout: 60_000,
  });
}

/** The Add panel's search, open. */
async function addSearch(page: Page) {
  const add = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Add", exact: true });
  if ((await add.getAttribute("aria-pressed")) !== "true") await add.click();
  const search = page.getByRole("combobox", { name: "Insert a block" });
  await expect(search).toBeVisible();
  return search;
}

/** Add a Menu from the Add panel, and answer its id. */
async function addMenu(page: Page): Promise<string> {
  const search = await addSearch(page);
  await search.fill("menu");
  await page.getByRole("option", { name: "Menu", exact: true }).click();
  await expect.poll(async () => (await selection(page)).length).toBe(1);
  const [id] = await selection(page);
  if (id === undefined) throw new Error("no new menu");
  return id;
}

/** The first question drawn over the canvas. */
const question = (page: Page) => page.locator(".nx-first-add__plate");

/** Narrow the question to this test's pages, where the site has many. */
async function narrowTo(page: Page, word: string): Promise<void> {
  const search = question(page).getByRole("searchbox", {
    name: "Search pages",
  });
  const rows = question(page)
    .getByRole("list", { name: "Pages" })
    .getByRole("listitem");
  // The search is offered once the list has come and holds many pages: asked
  // after the list is drawn, not before.
  await expect(rows.first()).toBeVisible();
  if (!(await search.isVisible())) return;
  await search.fill(word);
  // The list answers the search a moment after it is typed: read once it
  // holds only pages named with the word.
  await expect(rows.filter({ hasNotText: word })).toHaveCount(0);
}

/** The Menu's rows in Content › Links, by the names their handles read. */
function linkRows(page: Page) {
  return page
    .locator('[data-content-control="menu-links"]')
    .getByRole("button", { name: /^Move / });
}

async function undo(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Undo", exact: true }).click();
}

test.describe("the Menu block in the editor", () => {
  test.describe.configure({ timeout: 240_000 });

  test("is found in the Add panel by menu, nav, navigation, links and header", async ({
    page,
  }) => {
    const id = await createPage(
      page.request,
      `Find ${stamp()}`,
      `find-${stamp()}`
    );
    await openBuilder(page, id);
    const search = await addSearch(page);
    for (const word of ["menu", "nav", "navigation", "links", "header"]) {
      await search.fill(word);
      await expect(
        page.getByRole("option", { name: "Menu", exact: true }),
        `found by "${word}"`
      ).toBeVisible();
    }
  });

  test("asks which pages to link, published first; Add links is one undo step with the add", async ({
    page,
  }) => {
    const word = stamp();
    await createPage(page.request, `Draft ${word}`, `draft-${word}`, {
      status: "draft",
    });
    await createPage(page.request, `About ${word}`, `about-${word}`);
    await createPage(page.request, `Services ${word}`, `services-${word}`);
    const home = await createPage(page.request, `Home ${word}`, `home-${word}`);
    await openBuilder(page, home);
    const menu = await addMenu(page);

    await expect(question(page)).toContainText(
      "Which pages should this menu link to?"
    );
    await narrowTo(page, word);
    const pages = question(page).getByRole("list", { name: "Pages" });
    // Published first: this test's draft comes after every published page,
    // its own among them, whatever other pages the site holds.
    await expect(pages.getByRole("listitem").first()).toBeVisible();
    const words = await pages.getByRole("listitem").allTextContents();
    const at = (title: string) =>
      words.findIndex(each => each.startsWith(title));
    const draft = at(`Draft ${word}`);
    expect(draft).toBeGreaterThan(-1);
    for (const published of [`About ${word}`, `Services ${word}`]) {
      expect(at(published)).toBeGreaterThan(-1);
      expect(at(published)).toBeLessThan(draft);
    }
    expect(
      words.slice(draft).every(each => each.endsWith("Draft")),
      "every page after the first draft is a draft"
    ).toBe(true);
    await question(page)
      .getByRole("checkbox", { name: new RegExp(`About ${word}`) })
      .check();
    await question(page)
      .getByRole("checkbox", { name: new RegExp(`Services ${word}`) })
      .check();
    await question(page).getByRole("button", { name: "Add links" }).click();
    await expect(question(page)).toHaveCount(0);
    await expect(linkRows(page)).toHaveCount(2);
    await expect(linkRows(page).first()).toHaveAccessibleName(
      `Move About ${word}`
    );

    // The canvas draws the picked pages by their titles, as visitors see
    // them, and says nothing of hidden links.
    const drawn = canvasFrame(page).locator(
      `.nx-canvas [data-nx-node="${menu}"]`
    );
    await expect(drawn.getByRole("link")).toHaveText([
      `About ${word}`,
      `Services ${word}`,
    ]);
    await expect(page.locator(".nx-menu-empty__plate")).toHaveCount(0);

    // One Undo takes the whole Menu, links and all, away.
    await undo(page);
    await expect
      .poll(async () => (await structure(page)).includes(menu))
      .toBe(false);
  });

  test("Start empty keeps the Menu with no links, and the canvas says so", async ({
    page,
  }) => {
    const id = await createPage(
      page.request,
      `Empty ${stamp()}`,
      `empty-${stamp()}`
    );
    await openBuilder(page, id);
    await addMenu(page);
    await question(page).getByRole("button", { name: "Start empty" }).click();
    const plate = page.locator(".nx-menu-empty__plate");
    await expect(plate).toBeVisible();
    await expect(plate).toContainText("No links yet");
    // Its Add link opens the site's link picker in Content › Links.
    await plate.getByRole("button", { name: "Add link" }).click();
    await expect(
      page.getByRole("combobox", { name: /Search pages or paste/ })
    ).toBeVisible();
  });

  test("Add link adds a page and a pasted link", async ({ page }) => {
    const word = stamp();
    await createPage(page.request, `Pricing ${word}`, `pricing-${word}`);
    const id = await createPage(page.request, `Links ${word}`, `links-${word}`);
    await openBuilder(page, id);
    await addMenu(page);
    await question(page).getByRole("button", { name: "Start empty" }).click();
    await page.getByRole("tab", { name: "Content" }).click();

    const addLink = page
      .locator('[data-content-control="menu-links"]')
      .getByRole("button", { name: "Add link" });
    await addLink.click();
    const search = page.getByRole("combobox", {
      name: /Search pages or paste/,
    });
    await search.fill(`Pricing ${word}`);
    await page
      .getByRole("option", { name: new RegExp(`Pricing ${word}`) })
      .click();
    await expect(linkRows(page)).toHaveCount(1);

    await addLink.click();
    await search.fill("https://example.com");
    await search.press("Enter");
    await expect(linkRows(page)).toHaveCount(2);
    await expect(linkRows(page).last()).toHaveAccessibleName(
      "Move https://example.com"
    );
  });

  test("add, move, edit and remove are each one Undo step", async ({
    page,
  }) => {
    const id = await createPage(
      page.request,
      `Undo ${stamp()}`,
      `undo-${stamp()}`,
      {
        nodes: [
          {
            id: "menu",
            type: "core/menu",
            version: 1,
            props: {
              links: [
                { id: "a", label: "Alpha", href: "/alpha" },
                { id: "b", label: "Beta", href: "/beta" },
              ],
            },
          },
        ],
      }
    );
    await openBuilder(page, id);
    await clickBlock(page, "menu");
    await page.getByRole("tab", { name: "Content" }).click();
    const names = () =>
      linkRows(page).evaluateAll(rows =>
        rows.map(row => row.getAttribute("aria-label"))
      );
    await expect.poll(names).toEqual(["Move Alpha", "Move Beta"]);

    // Move, by keyboard on the handle.
    await page.getByRole("button", { name: "Move Beta" }).press("ArrowUp");
    await expect.poll(names).toEqual(["Move Beta", "Move Alpha"]);
    await undo(page);
    await expect.poll(names).toEqual(["Move Alpha", "Move Beta"]);

    // Edit a label.
    await page.getByRole("button", { name: /^Alpha/, expanded: false }).click();
    const label = page.getByLabel("Label", { exact: true });
    await label.fill("First");
    await label.press("Enter");
    await expect.poll(names).toEqual(["Move First", "Move Beta"]);
    await undo(page);
    await expect.poll(names).toEqual(["Move Alpha", "Move Beta"]);

    // Remove, from the row's ⋯.
    await page.getByRole("button", { name: "More actions for Beta" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect.poll(names).toEqual(["Move Alpha"]);
    await undo(page);
    await expect.poll(names).toEqual(["Move Alpha", "Move Beta"]);

    // Add, a pasted link.
    await page
      .locator('[data-content-control="menu-links"]')
      .getByRole("button", { name: "Add link" })
      .click();
    const search = page.getByRole("combobox", {
      name: /Search pages or paste/,
    });
    await search.fill("https://example.com/c");
    await search.press("Enter");
    await expect
      .poll(names)
      .toEqual(["Move Alpha", "Move Beta", "Move https://example.com/c"]);
    await undo(page);
    await expect.poll(names).toEqual(["Move Alpha", "Move Beta"]);
  });

  test("a row never runs past the panel, so revealing its ⋯ never shifts the list sideways", async ({
    page,
  }) => {
    // A link whose address is longer than the panel is wide: drawn whole,
    // it widened its row past the Links section, which clips rather than
    // scrolls, and a ⋯ brought into view (by an assistive tool or a
    // keyboard) then scrolled the section sideways with no way back.
    const href =
      "https://www.example.com/parts-and-service/heavy-equipment/financing-options-and-offers";
    const id = await createPage(
      page.request,
      `Wide ${stamp()}`,
      `wide-${stamp()}`,
      {
        nodes: [
          {
            id: "menu",
            type: "core/menu",
            version: 1,
            props: { links: [{ id: "a", label: "Financing", href }] },
          },
        ],
      }
    );
    await openBuilder(page, id);
    await clickBlock(page, "menu");
    await page.getByRole("tab", { name: "Content" }).click();
    const more = page.getByRole("button", {
      name: "More actions for Financing",
    });
    await expect(more).toBeAttached();
    const section = page
      .locator('[data-slot="accordion-content"]')
      .filter({ has: page.locator('[data-content-control="menu-links"]') });
    /** How far the Links section runs past its width, and how far it is scrolled. */
    const overflow = () =>
      section.evaluate(element => ({
        past: element.scrollWidth - element.clientWidth,
        scrolled: element.scrollLeft,
      }));
    const reveal = () =>
      more.evaluate(element =>
        element.scrollIntoView({ block: "center", inline: "center" })
      );

    // The control: the address drawn whole, as it was, runs past the panel
    // and the ⋯ revealed shifts the section, so this test sees the fault.
    const whole = await page.addStyleTag({
      content:
        ".nx-menu-links__head .nx-form-fields__type { flex: 0 0 auto !important; max-inline-size: none !important; }",
    });
    expect((await overflow()).past).toBeGreaterThan(0);
    await reveal();
    expect((await overflow()).scrolled).toBeGreaterThan(0);
    await whole.evaluate(node => node.parentNode?.removeChild(node));
    await section.evaluate(element => {
      element.scrollLeft = 0;
    });

    // As shipped: the address gives way, so there is nothing to shift.
    expect(await overflow()).toEqual({ past: 0, scrolled: 0 });
    await reveal();
    expect(await overflow()).toEqual({ past: 0, scrolled: 0 });
    // Its whole address is still said, where it is cut short.
    await expect(
      page.locator(".nx-menu-links__head .nx-form-fields__type", {
        hasText: "https://www.example.com",
      })
    ).toHaveAttribute("title", href);
  });

  test("Page checks lists two menus left with the same name", async ({
    page,
  }) => {
    const links = [{ id: "a", label: "A", href: "/a" }];
    const id = await createPage(
      page.request,
      `Names ${stamp()}`,
      `names-${stamp()}`,
      {
        nodes: [
          { id: "m1", type: "core/menu", version: 1, props: { links } },
          { id: "m2", type: "core/menu", version: 1, props: { links } },
        ],
      }
    );
    await openBuilder(page, id);
    await page
      .locator('[data-topbar="end"]')
      .getByRole("button", { name: /^(\d+ checks?|Checks)\b/ })
      .click();
    const list = page.getByRole("dialog", { name: "Page checks" });
    await expect(list).toContainText("Two menus are both called Menu");
    await expect(list).toContainText("Give one another name in Advanced.");
  });
});
