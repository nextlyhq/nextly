/**
 * A shared frame around an entry designed one by one, against the
 * `entry-articles` fixture, whose articles each have a Page Builder field of
 * their own (Body) and are served with the collection's template.
 *
 * 1. The article opens in the page editor with the published frame drawn
 *    around its own design, greyed: the frame's strip above, its related
 *    list below, the article's blocks between them.
 * 2. Pressing the frame selects nothing; the article's blocks edit as usual.
 * 3. Someone who may update templates gets Edit frame, saying it opens a
 *    new tab, which opens the frame there.
 * 4. The site draws the article inside the frame, in that order.
 *
 * The fixture's one template is given its design here, under its lock.
 *
 * @module tests/builder-entry-frame.spec
 */
import { expect, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasBlock, canvasFrame } from "./support/canvas-frame";
import {
  article,
  articlesTemplate,
  documentOf,
  entryContentBlock,
  textBlock,
} from "./support/entry-articles";
import { LOCK } from "./support/locks";
import { fileAccount, test } from "./support/test";

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ lock: [LOCK.entryArticlesTemplate] });

const STRIP = "Shared strip: client, date and industry";
const RELATED = "Related case studies";

/** The frame: a strip, the article's own Body, and a related list. */
const FRAME = documentOf("template", [
  textBlock("00000000-0000-4000-8000-0000001003a1", STRIP),
  entryContentBlock("00000000-0000-4000-8000-0000001003a2", "body"),
  textBlock("00000000-0000-4000-8000-0000001003a3", RELATED),
]);

async function openArticle(page: Page, id: string): Promise<void> {
  await gotoAdmin(page, `/collections/entry-articles/${id}/builder?field=body`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
}

test.describe("a shared frame around a designed entry", () => {
  test.describe.configure({ timeout: 240_000 });

  let templateId: string;

  test.beforeAll(async ({ playwright }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
    const admin = await playwright.request.newContext({
      baseURL,
      storageState: await fileAccount(baseURL, testInfo),
    });
    try {
      templateId = await articlesTemplate(admin, FRAME, true);
    } finally {
      await admin.dispose();
    }
  });

  test("draws the published frame greyed around the article's own design, out of reach, with Edit frame", async ({
    page,
    context,
  }) => {
    await gotoAdmin(page, "/");
    const mark = `EF${Date.now().toString(36)}`;
    const story = `${mark} the article story of its own`;
    const storyId = "00000000-0000-4000-8000-0000001003b1";
    const slug = `${mark.toLowerCase()}-framed`;
    const id = await article(page.request, {
      title: `${mark} Framed article`,
      slug,
      body: documentOf("page", [textBlock(storyId, story)]),
    });

    // 1. The frame around the design, in order, each part greyed and named.
    await openArticle(page, id);
    const frame = canvasFrame(page);
    const top = frame.locator('[data-nx-entry-frame="before"]');
    const bottom = frame.locator('[data-nx-entry-frame="after"]');
    await expect(top).toContainText(STRIP, { timeout: 30_000 });
    await expect(bottom).toContainText(RELATED);
    const [topBox, storyBox, bottomBox] = await Promise.all([
      top.boundingBox(),
      canvasBlock(page, storyId).boundingBox(),
      bottom.boundingBox(),
    ]);
    expect(topBox && storyBox && bottomBox).toBeTruthy();
    expect(topBox!.y + topBox!.height).toBeLessThanOrEqual(storyBox!.y + 1);
    expect(bottomBox!.y).toBeGreaterThanOrEqual(
      storyBox!.y + storyBox!.height - 1
    );
    await expect(top.locator(".nx-canvas-region__content")).toHaveAttribute(
      "inert",
      ""
    );
    // Nothing in the frame is a block the editor can address.
    await expect(top.locator("[data-nx-node]")).toHaveCount(0);

    // 2. The article's block selects as usual; pressing the frame keeps it.
    const card = page.locator(".nx-block-card__title");
    await canvasBlock(page, storyId).click();
    await expect(card).toBeVisible();
    const selected = await card.textContent();
    await top.getByText(STRIP).click({ force: true });
    await bottom.getByText(RELATED).click({ force: true });
    await expect(card).toHaveText(selected ?? "");

    // 3. Edit frame, saying it opens a new tab, opens the frame there.
    const edit = top.getByRole("button", {
      name: "Edit frame. Opens the frame in a new tab",
    });
    await expect(edit).toHaveAttribute("title", "Opens the frame in a new tab");
    const opened = context.waitForEvent("page");
    await edit.click();
    const tab = await opened;
    await tab.waitForLoadState("domcontentloaded");
    expect(tab.url()).toContain(`/collections/templates/${templateId}/builder`);
    await tab.close();

    // 4. The site draws the article inside the frame, in that order.
    const site = await page.request.get(`/articles/${slug}`);
    expect(site.ok()).toBe(true);
    const html = await site.text();
    const at = (words: string) => html.indexOf(words);
    expect(at(STRIP)).toBeGreaterThan(-1);
    expect(at(story)).toBeGreaterThan(at(STRIP));
    expect(at(RELATED)).toBeGreaterThan(at(story));
  });
});
