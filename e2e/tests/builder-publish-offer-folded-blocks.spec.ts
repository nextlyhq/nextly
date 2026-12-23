/**
 * "Choose what to publish…" on a page whose every blocks field is folded out
 * of sight: each sits in a named group inside a repeater whose rows start
 * collapsed, so none is drawn as the editor opens, and the dialog still
 * names what each row uses.
 *
 * The collection holding such pages (`folded-blocks-pages`) is one no usage
 * count can reach, so a site holding it counts every use as a floor. It is
 * registered only on a playground started for these specs
 * (`NEXTLY_E2E_FOLDED_BLOCKS=1`), which run by themselves
 * (`E2E_FOLDED_BLOCKS_ONLY=1`), so every other run's counts stay whole.
 *
 * @module tests/builder-publish-offer-folded-blocks.spec
 */
import { expect } from "@playwright/test";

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

const FOLDED = `${API}/collections/folded-blocks-pages/entries`;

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
