/**
 * Publishing chosen parts of a translated page whose components are not
 * published: "Choose what to publish…" names the components the chosen parts
 * use, offers to publish them too, ticked, and publishes them before the
 * parts.
 *
 * Seeded through the admin API as the dev administrator, who may publish
 * everything. A builder-first page keeps its sections once for every
 * language, so they go live with the shared fields, and the dialog names
 * what they use once the shared fields are chosen. A folded page keeps every
 * blocks field in a repeater's rows that start collapsed, so none is drawn,
 * and the dialog still names what each row uses.
 *
 * @module tests/builder-publish-offer-languages.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const API = "/admin/api";
const PAGES = `${API}/collections/builder-first-pages/entries`;
const FOLDED = `${API}/collections/folded-blocks-pages/entries`;

const stamp = () =>
  `${Date.now().toString(36)}${Math.round(Math.random() * 1e4).toString(36)}`;

async function ok(
  response: { ok(): boolean; status(): number; text(): Promise<string> },
  what: string
): Promise<void> {
  expect(
    response.ok(),
    `${what}: ${response.status()} ${await response.text()}`
  ).toBe(true);
}

/** A draft component, by id. */
async function draftComponent(
  api: APIRequestContext,
  title: string
): Promise<string> {
  const created = await api.post(`${API}/collections/components/entries`, {
    data: {
      title,
      slug: title.toLowerCase().replaceAll(" ", "-"),
      content: {
        formatVersion: 1,
        kind: "component",
        nodes: [
          {
            id: "h",
            type: "core/heading",
            version: 1,
            props: { text: title, level: "h2" },
          },
        ],
      },
      status: "draft",
    },
  });
  await ok(created, `creating ${title}`);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

const placing = (ids: readonly string[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes: ids.map((componentId, i) => ({
    id: `place-${String(i)}`,
    type: "nextly/component-instance",
    version: 1,
    props: { componentId },
  })),
});

/** A never-published page in English and Spanish, its sections placing `places`. */
async function draftPage(
  api: APIRequestContext,
  title: string,
  places: readonly string[]
): Promise<string> {
  const created = await api.post(`${PAGES}?locale=en`, {
    data: { title, sections: placing(places), status: "draft" },
  });
  await ok(created, "creating the page");
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  await ok(
    await api.patch(`${PAGES}/${id}?locale=es`, {
      data: { title: `${title} (es)`, _overwrite: true },
    }),
    "saving Spanish"
  );
  return id;
}

async function statusOf(api: APIRequestContext, id: string): Promise<unknown> {
  const read = await api.get(
    `${API}/collections/components/entries/${id}?status=all`
  );
  await ok(read, `reading component ${id}`);
  const body = (await read.json()) as {
    item?: { status?: unknown };
    status?: unknown;
  };
  return body.item?.status ?? body.status;
}

/** "Choose what to publish…", from the Publish split's arrow, with English chosen and the shared fields a first publish takes. */
async function choose(page: Page, id: string, slug = "builder-first-pages") {
  await gotoAdmin(page, `/collections/${slug}/${id}`);
  await openChoice(page);
  return chosenDialog(page);
}

/** Opens "Choose what to publish…" from the editor on screen. */
async function openChoice(page: Page): Promise<void> {
  await page.getByRole("button", { name: "More ways to publish" }).click();
  await page.getByRole("menuitem", { name: /Choose what to publish/ }).click();
}

/** The dialog, with English chosen once it has described the parts. */
async function chosenDialog(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Choose what to publish" });
  await expect(dialog).toBeVisible();
  // A first publish takes the shared fields itself: once the dialog has
  // described the parts they are chosen and cannot be unticked, so only
  // English is ticked by hand.
  await expect(
    dialog.getByText(/a first publish always takes them/)
  ).toBeVisible();
  const english = dialog.getByRole("checkbox", { name: "English" });
  if (!(await english.isChecked())) await english.click();
  return dialog;
}

test.describe("the publish question when choosing what to publish", () => {
  test("names the components the shared fields use, and publishes them too", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/");
    const api = page.request;
    const s = stamp();
    const card = await draftComponent(api, `Card ${s}`);
    const banner = await draftComponent(api, `Banner ${s}`);
    const id = await draftPage(api, `Offer ${s}`, [card, banner]);

    const dialog = await choose(page, id);

    await expect(dialog).toContainText(
      "2 components the shared fields use aren't published"
    );
    await expect(dialog).toContainText(`Card ${s}`);
    await expect(dialog).toContainText(`Banner ${s}`);
    await expect(
      dialog.getByRole("checkbox", { name: "Publish them too" })
    ).toBeChecked();

    await dialog.getByRole("button", { name: "Publish selected" }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    expect(await statusOf(api, card)).toBe("published");
    expect(await statusOf(api, banner)).toBe("published");
  });

  test("leaves them unpublished when Publish them too is unticked", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/");
    const api = page.request;
    const s = stamp();
    const card = await draftComponent(api, `Card ${s}`);
    const banner = await draftComponent(api, `Banner ${s}`);
    const id = await draftPage(api, `Offer ${s}`, [card, banner]);

    const dialog = await choose(page, id);
    await expect(dialog).toContainText(
      "2 components the shared fields use aren't published"
    );
    await dialog.getByRole("checkbox", { name: "Publish them too" }).click();

    await dialog.getByRole("button", { name: "Publish selected" }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    expect(await statusOf(api, card)).toBe("draft");
    expect(await statusOf(api, banner)).toBe("draft");
  });

  test("names what each folded row uses, though no blocks field is drawn", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/");
    const api = page.request;
    const s = stamp();
    const card = await draftComponent(api, `Card ${s}`);
    const banner = await draftComponent(api, `Banner ${s}`);
    // Two rows, each a group holding a blocks field: one places the card,
    // the other the banner.
    const created = await api.post(`${FOLDED}?locale=en`, {
      data: {
        title: `Folded ${s}`,
        sections: [
          { panel: { body: placing([card]) } },
          { panel: { body: placing([banner]) } },
        ],
        status: "draft",
      },
    });
    await ok(created, "creating the folded page");
    const id = ((await created.json()) as { item: { id: string } }).item.id;
    await ok(
      await api.patch(`${FOLDED}/${id}?locale=es`, {
        data: { title: `Folded ${s} (es)`, _overwrite: true },
      }),
      "saving Spanish"
    );

    await gotoAdmin(page, `/collections/folded-blocks-pages/${id}`);
    // The rows start collapsed: no blocks field of the page is drawn.
    await expect(
      page.getByRole("button", { name: /Sections/, expanded: false })
    ).toBeVisible();
    await openChoice(page);
    const dialog = await chosenDialog(page);

    await expect(dialog).toContainText(
      "2 components the shared fields use aren't published"
    );
    await expect(dialog).toContainText(`Card ${s}`);
    await expect(dialog).toContainText(`Banner ${s}`);
    await dialog.getByRole("button", { name: "Publish selected" }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    expect(await statusOf(api, card)).toBe("published");
    expect(await statusOf(api, banner)).toBe("published");
  });

  test("names the unpublished header of a page's stored Layout, from the dialog beside the editor", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/");
    const api = page.request;
    const s = stamp();
    const header = await draftComponent(api, `Header ${s}`);
    const layoutTitle = `Layout ${s}`;
    const layout = await api.post(`${API}/collections/layouts/entries`, {
      data: {
        title: layoutTitle,
        slug: `layout-${s}`,
        areas: [{ area: "header", component: header }],
        status: "draft",
      },
    });
    await ok(layout, "creating the Layout");
    const layoutId = ((await layout.json()) as { item: { id: string } }).item
      .id;
    // A page of the plugin's own pages, drawn inside that Layout, with a
    // content that places nothing: only its Layout holds what isn't live.
    const created = await api.post(`${API}/collections/pages/entries`, {
      data: {
        title: `Laid out ${s}`,
        slug: `laid-out-${s}`,
        content: placing([]),
        layout: layoutId,
        status: "draft",
      },
    });
    await ok(created, "creating the page");
    const id = ((await created.json()) as { item: { id: string } }).item.id;

    await gotoAdmin(page, `/collections/pages/${id}`);
    await openChoice(page);
    const dialog = page.getByRole("dialog", { name: "Choose what to publish" });
    await expect(dialog).toBeVisible();

    await expect(dialog).toContainText(
      "this page's header & footer aren't published"
    );
    await expect(dialog).toContainText(`Header ${s}`);
    await expect(dialog).toContainText(layoutTitle);
    // An untranslated page is its shared fields: the dialog's Publish.
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    expect(await statusOf(api, header)).toBe("published");
  });
});
