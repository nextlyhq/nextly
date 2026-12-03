/**
 * Publishing chosen languages of a page whose components are not published:
 * "Choose what to publish…" names the components those languages use, offers
 * to publish them too, ticked, and publishes them before the languages.
 *
 * Seeded through the admin API as the dev administrator, who may publish
 * everything. A translated page keeps its blocks per language, so each
 * language places a component of its own, and the dialog names those of the
 * languages chosen.
 *
 * @module tests/builder-publish-offer-languages.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const API = "/admin/api";
const PAGES = `${API}/collections/translated-pages/entries`;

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

const placing = (componentId: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "place-0",
      type: "nextly/component-instance",
      version: 1,
      props: { componentId },
    },
  ],
});

/** A never-published page, in English and Spanish, each placing its own component. */
async function draftPage(
  api: APIRequestContext,
  title: string,
  english: string,
  spanish: string
): Promise<string> {
  const created = await api.post(`${PAGES}?locale=en`, {
    data: { title, layout: placing(english) },
  });
  await ok(created, "creating the page");
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  await ok(
    await api.patch(`${PAGES}/${id}?locale=es`, {
      data: {
        title: `${title} (es)`,
        layout: placing(spanish),
        _overwrite: true,
      },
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

/** "Choose what to publish…", from the Publish split's arrow. */
async function choose(page: Page, id: string) {
  await gotoAdmin(page, `/collections/translated-pages/${id}`);
  await page.getByRole("button", { name: "More ways to publish" }).click();
  await page.getByRole("menuitem", { name: /Choose what to publish/ }).click();
  const dialog = page.getByRole("dialog", { name: "Choose what to publish" });
  await expect(dialog).toBeVisible();
  const spanish = dialog.getByRole("checkbox", { name: "Spanish" });
  if (!(await spanish.isChecked())) await spanish.click();
  await expect(dialog.getByRole("checkbox", { name: "English" })).toBeChecked();
  return dialog;
}

test.describe("the publish question when choosing what to publish", () => {
  test("names the components the chosen languages use, and publishes them with the languages", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAdmin(page, "/");
    const api = page.request;
    const s = stamp();
    const card = await draftComponent(api, `Card en ${s}`);
    const banner = await draftComponent(api, `Banner es ${s}`);
    const id = await draftPage(api, `Offer ${s}`, card, banner);

    const dialog = await choose(page, id);

    await expect(dialog).toContainText(
      "2 components these languages use aren't published"
    );
    await expect(dialog).toContainText(`Card en ${s}`);
    await expect(dialog).toContainText(`Banner es ${s}`);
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
    const card = await draftComponent(api, `Card en ${s}`);
    const banner = await draftComponent(api, `Banner es ${s}`);
    const id = await draftPage(api, `Offer ${s}`, card, banner);

    const dialog = await choose(page, id);
    await dialog.getByRole("checkbox", { name: "Publish them too" }).click();

    await dialog.getByRole("button", { name: "Publish selected" }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    expect(await statusOf(api, card)).toBe("draft");
    expect(await statusOf(api, banner)).toBe("draft");
  });
});
