/**
 * An address given to the link search keeps every character, however fast
 * it comes: pasted, or typed with no pause between keys or at a person's
 * pace, once the search has focus and straight after the Link is pressed, it
 * is saved and published as given.
 *
 * With no pause between keys the search used to lose a letter every fifty or
 * so: it scheduled work on every key that waited behind the next one, until
 * React refused a key's update as a runaway loop and the field put the text
 * before it back.
 *
 * Written to run on the production server (`E2E_SERVER=production`) as well
 * as on dev: the keys come as fast as a production build answers them.
 *
 * @module tests/link-search-keeps-every-key.spec
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { canvasRoot, pressSave, selection } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

const ENTRIES = "/admin/api/collections/pages/entries";
const BOX = "00000000-0000-4000-8000-00000000e283";
const WORDS = "00000000-0000-4000-8000-00000000e284";
const OLD_LINK = "https://example.com/old";

/** Long, with runs of digits, as a shop's product address is. */
const LONG_LINK =
  "https://shop.example.com/collections/summer-2026/products/item-12345678901234567890?ref=campaign_0042&variant=31415926535897932384&utm_source=newsletter";

const NODES = [
  {
    id: BOX,
    type: "core/box",
    version: 1,
    props: { link: OLD_LINK, linkLabel: "Our shop" },
    slots: {
      children: [
        {
          id: WORDS,
          type: "core/text",
          version: 1,
          props: { text: "Words in a linked box" },
        },
      ],
    },
  },
];

/** A published page of its own holding the linked Box. */
async function createPage(page: Page): Promise<{ id: string; slug: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const slug = `link-keys-${stamp}`;
  const created = await page.request.post(ENTRIES, {
    data: {
      title: `Link keys ${stamp}`,
      slug,
      status: "published",
      content: { formatVersion: 1, kind: "page", nodes: NODES },
    },
  });
  expect(
    created.ok(),
    `creating a page: ${created.status()} ${await created.text()}`
  ).toBe(true);
  const body = (await created.json()) as { item: { id: string } };
  return { id: body.item.id, slug };
}

async function openBuilder(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(
    (await canvasRoot(page)).locator(`[data-nx-node="${BOX}"]`)
  ).toBeVisible({ timeout: 60_000 });
}

/** Select the Box from its row in Layers, so the click lands on no child. */
async function selectBox(page: Page): Promise<void> {
  const toggle = page.getByRole("button", { name: "Layers", exact: true });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") {
    await toggle.click();
  }
  await page
    .getByRole("tree", { name: "Layers" })
    .locator(`[data-nx-layer="${BOX}"]`)
    .click();
  await expect.poll(() => selection(page)).toEqual([BOX]);
}

/** The Box's Link, its section opened where it is folded. */
async function linkTrigger(page: Page): Promise<Locator> {
  const content = page.getByRole("tabpanel", { name: "Content" });
  const trigger = content.getByRole("button", { name: /^Link:/ });
  if (!(await trigger.isVisible())) {
    await content
      .getByRole("button", { name: /^Link\b/ })
      .first()
      .click();
  }
  await expect(trigger).toBeVisible();
  return trigger;
}

const search = (page: Page): Locator =>
  page.getByRole("combobox", {
    name: "Search pages or paste a link for link",
  });

/** The Box's link as saved, its working draft laid over the stored row. */
async function savedLink(page: Page, id: string): Promise<unknown> {
  const nodes = await storedPageNodes(page.request, ENTRIES, id);
  return nodes.find(node => node.id === BOX)?.props;
}

/** The Box's link in the published row, without the working draft. */
async function publishedLink(page: Page, id: string): Promise<unknown> {
  const response = await page.request.get(
    `${ENTRIES}/${encodeURIComponent(id)}`
  );
  expect(response.ok(), await response.text()).toBe(true);
  const body = (await response.json()) as {
    content?: { nodes?: Record<string, unknown>[] };
  };
  return body.content?.nodes?.find(node => node.id === BOX)?.props;
}

/**
 * Take the address the field shows as the Box's link, save, publish, and
 * read it back: saved, published, and on the published page.
 */
async function keptThrough(
  page: Page,
  id: string,
  slug: string,
  link: string
): Promise<void> {
  // The field shows every character before anything is written.
  await expect(search(page)).toHaveValue(link);
  await search(page).press("Enter");
  await expect(search(page)).toBeHidden();

  await pressSave(page);
  await expect
    .poll(async () => (await savedLink(page, id)) as object, {
      timeout: 30_000,
    })
    .toMatchObject({ link });

  const bar = page.locator('[data-topbar="end"]');
  const publish = bar.locator('[data-action="publish"]');
  await expect(publish).not.toHaveText("Published");
  await publish.click();
  await expect(publish).toHaveText("Published", { timeout: 30_000 });
  await expect
    .poll(async () => (await publishedLink(page, id)) as object, {
      timeout: 30_000,
    })
    .toMatchObject({ link });

  await page.goto(`/${slug}`);
  await expect(page.getByText("Words in a linked box")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator(`a[href="${link}"]`)).toHaveCount(1);
}

test.describe("a link given to a linked Box", () => {
  test.describe.configure({ timeout: 240_000 });

  test("pasted, is saved and published with every character", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const { id, slug } = await createPage(page);
    await openBuilder(page, id);
    await selectBox(page);
    await (await linkTrigger(page)).click();
    await expect(search(page)).toBeFocused();
    await page.evaluate(text => navigator.clipboard.writeText(text), LONG_LINK);
    await search(page).press("ControlOrMeta+a");
    await search(page).press("ControlOrMeta+v");
    await keptThrough(page, id, slug, LONG_LINK);
  });

  // No pause between keys, as a script types; 40 ms between them, as a
  // person who types fast does.
  for (const { pace, delay } of [
    { pace: "with no pause between keys", delay: 0 },
    { pace: "at a person's pace", delay: 40 },
  ]) {
    test(`typed ${pace} once the search has focus, is saved and published as typed`, async ({
      page,
    }) => {
      const { id, slug } = await createPage(page);
      await openBuilder(page, id);
      await selectBox(page);
      await (await linkTrigger(page)).click();
      await expect(search(page)).toBeFocused();
      await search(page).press("ControlOrMeta+a");
      await page.keyboard.type(LONG_LINK, { delay });
      await keptThrough(page, id, slug, LONG_LINK);
    });

    test(`typed ${pace} the moment the Link is pressed, is saved and published as typed`, async ({
      page,
    }) => {
      const { id, slug } = await createPage(page);
      await openBuilder(page, id);
      await selectBox(page);
      // No wait for the search to take focus: the keys start as the press
      // ends.
      await (await linkTrigger(page)).click();
      await page.keyboard.type(LONG_LINK, { delay });
      await keptThrough(page, id, slug, LONG_LINK);
    });
  }
});
