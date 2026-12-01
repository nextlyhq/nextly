/**
 * Keys typed into the panel's Text box the moment it is focused, while its
 * editor is still loading, are all kept, in order.
 *
 * The box is not editable until the admin's one rich-text editor attaches to
 * it, which the box asks for when it is focused; the editor is loaded as soon
 * as the box is drawn. Keys typed before it attaches are kept by the box and
 * handed to the editor once it does. Each trial opens the builder afresh, then HOLDS the
 * editor's code: every script the page asks for after the Text block is
 * selected and that carries the editor (Lexical) is kept back until the keys
 * are typed. So the twenty characters, typed with no delay between keys, are
 * typed while the editor is certainly still loading, not merely probably.
 * The trial first checks that a script was held, so a build that already
 * carried the editor fails loudly rather than passing without testing
 * anything.
 *
 * What each trial asserts, and the broken version it rules out: once the
 * editor is let through, the box holds exactly the twenty characters, in
 * order, and no note blames the page's size. A box that dropped the keys
 * typed while the editor loaded, or reordered them, fails.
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

/** What only the editor's own code carries: Lexical's marks on what it edits. */
const EDITOR_CODE = /__lexical|data-lexical-editor/;

/**
 * Holds the editor's scripts the page asks for once armed, until released.
 * Scripts asked for before arming, and those not carrying the editor, pass at
 * once.
 */
async function holdEditorCode(page: Page) {
  let armed = false;
  let held = 0;
  let release: () => void = () => {};
  const released = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/_next/static/**/*.js", async route => {
    if (!armed) return route.continue();
    const response = await route.fetch();
    const body = await response.text();
    if (EDITOR_CODE.test(body)) {
      held += 1;
      await released;
    }
    await route.fulfill({ response, body });
  });
  return {
    arm: () => {
      armed = true;
    },
    held: () => held,
    release: () => release(),
  };
}

/** One trial: a fresh builder, the box typed into while its editor is held. */
async function trial(page: Page, id: string): Promise<string> {
  await page.setViewportSize({ width: 1440, height: 900 });
  const hold = await holdEditorCode(page);
  try {
    await gotoAdmin(page, `/collections/pages/${id}/builder?field=content`);
    await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(await block(page, TEXT)).toBeVisible({ timeout: 30_000 });
    hold.arm();
    await clickBlock(page, TEXT);
    const box = page
      .getByRole("tabpanel", { name: "Content" })
      .getByRole("textbox", { name: "Text", exact: true });
    await expect(box).toBeVisible({ timeout: 30_000 });
    // The editor is loading, and held: without this the trial could pass on
    // an editor that was already there.
    await expect
      .poll(hold.held, {
        message: "the editor's code was not asked for once the box was drawn",
        timeout: 30_000,
      })
      .toBeGreaterThan(0);
    // Focus starts the attach, which waits for the held editor: the box says
    // it is loading only from then on. Checked after the click and before the
    // keys, which is safe because nothing can attach while the editor's code
    // is held, so the keys below are typed before it attaches.
    await box.click();
    await expect(box).toHaveAttribute("aria-busy", "true");
    // No wait between keys.
    await page.keyboard.type(TYPED, { delay: 0 });
    hold.release();
    // The keys are shown once the editor attaches, or never; the expectation
    // below is the trial's, so this only waits for the editor to settle.
    await expect(box)
      .toHaveText(TYPED, { timeout: 15_000 })
      .catch(() => undefined);
    return (await box.textContent()) ?? "";
  } finally {
    hold.release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
}

test.describe("keys typed into a Text box while its editor loads", () => {
  test.describe.configure({ timeout: 300_000 });

  test("are all kept, in order", async ({ page }) => {
    const results: string[] = [];
    for (let round = 0; round < 3; round += 1) {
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
    console.log(
      `early keys: ${results.map(result => JSON.stringify(result)).join(", ")}`
    );
    expect(results).toEqual(Array.from({ length: 3 }, () => TYPED));
  });
});
