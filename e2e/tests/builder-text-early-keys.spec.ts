/**
 * Keys typed into the panel's Text box the moment it is focused, while its
 * editor may still be getting ready, are all kept, in order.
 *
 * The box is not editable until the admin's one rich-text editor attaches to
 * it, which the box asks for when it is focused; the editor is loaded as soon
 * as the box is drawn. Keys typed before it attaches would land on an element
 * that takes none. Each trial opens the builder afresh (the editor not yet
 * loaded), selects a Text block, clicks its box and at once types twenty
 * characters with no delay between keys: as fast as the test tool types.
 * Half the trials run with the page's CPU slowed four times, which widens the
 * window between focusing the box and the editor attaching, as on a slower
 * machine.
 *
 * What each trial asserts, and the broken version it rules out: the box
 * holds exactly the twenty characters, in order, and no note blames the
 * page's size. A box that dropped the first keys, or reordered them, fails.
 *
 * @module tests/builder-text-early-keys
 */
import { expect, type Page } from "@playwright/test";

import { block, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { test } from "./support/test";

const PAGES = "/admin/api/collections/pages/entries";
const TEXT = "00000000-0000-4000-8000-0000000c6001";
const TYPED = "abcdefghijklmnopqrst";

/** A draft page of one empty Text block, and its id. */
async function seedPage(page: Page): Promise<string> {
  const t = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const answer = await page.request.post(PAGES, {
    data: {
      title: `Early keys ${t}`,
      slug: `early-keys-${t}`,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: TEXT,
            type: "core/text",
            version: 2,
            props: {
              text: {
                root: {
                  type: "root",
                  children: [{ type: "paragraph", children: [] }],
                },
              },
            },
          },
        ],
      },
    },
  });
  expect(answer.ok(), `seeding the page: ${String(answer.status())}`).toBe(
    true
  );
  return ((await answer.json()) as { item: { id: string } }).item.id;
}

/** One trial: a fresh builder, the box focused and typed into at once. */
async function trial(page: Page, id: string): Promise<string> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  await expect(await block(page, TEXT)).toBeVisible({ timeout: 30_000 });
  await clickBlock(page, TEXT);
  const box = page
    .getByRole("tabpanel", { name: "Content" })
    .getByRole("textbox", { name: "Text", exact: true });
  // No wait between the click and the keys, nor between keys.
  await box.click();
  await page.keyboard.type(TYPED, { delay: 0 });
  // Whatever the box was going to take, it has taken by now.
  await page.waitForTimeout(800);
  return (await box.textContent()) ?? "";
}

test.describe("keys typed into a Text box as it gets ready", () => {
  test.describe.configure({ timeout: 300_000 });

  for (const slowed of [false, true]) {
    test(`are all kept, in order${slowed ? ", on a CPU slowed four times" : ""}`, async ({
      page,
    }) => {
      if (slowed) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      }
      const results: string[] = [];
      for (let round = 0; round < 5; round += 1) {
        const id = await seedPage(page);
        try {
          results.push(await trial(page, id));
          // The box's notes are status lines; none blames the page's size.
          await expect(
            page
              .getByRole("tabpanel", { name: "Content" })
              .getByRole("status")
              .filter({ hasText: /size|too (big|large)|limit/i })
          ).toHaveCount(0);
        } finally {
          await page.request.delete(`${PAGES}/${id}`);
        }
      }
      test.info().annotations.push({
        type: "typed",
        description: results.map(result => JSON.stringify(result)).join(", "),
      });
      console.log(
        `early keys${slowed ? " (CPU ×4)" : ""}: ${results.map(result => JSON.stringify(result)).join(", ")}`
      );
      expect(results).toEqual(Array.from({ length: 5 }, () => TYPED));
    });
  }
});
