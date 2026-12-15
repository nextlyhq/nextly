/**
 * Publishing chosen parts of a translated page whose components are not
 * published: "Choose what to publish…" names the components the chosen parts
 * use, offers to publish them too, ticked, and publishes them before the
 * parts.
 *
 * Seeded through the admin API as the dev administrator, who may publish
 * everything. A builder-first page keeps its sections once for every
 * language, so they go live with the shared fields, and the dialog names
 * what they use once the shared fields are chosen. (A page whose blocks
 * fields are all folded away is `builder-publish-offer-folded-blocks`, run on
 * a site of its own.)
 *
 * @module tests/builder-publish-offer-languages.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import {
  API,
  chosenDialog,
  draftComponent,
  ok,
  openChoice,
  placing,
  stamp,
  statusOf,
} from "./support/publish-choice";
import { test } from "./support/test";

const PAGES = `${API}/collections/builder-first-pages/entries`;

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

/** "Choose what to publish…", from the Publish split's arrow, with English chosen and the shared fields a first publish takes. */
async function choose(page: Page, id: string, slug = "builder-first-pages") {
  await gotoAdmin(page, `/collections/${slug}/${id}`);
  await openChoice(page);
  return chosenDialog(page);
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
});
