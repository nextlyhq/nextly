/**
 * The page editor for a client whose role may change words and images and
 * nothing else built with the Page Builder, and may not publish: the words
 * edit, the controls each missing switch covers are disabled with the
 * reason, an edit no control covers (Delete on a block) is refused with the
 * reason, and the bar offers a draft's save rather than Publish.
 *
 * @module tests/builder-role-rights.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { block, clickBlock, pressSave } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { replaceWords } from "./support/rich-field";
import { createEntry } from "./support/runtime-collection";
import { fileAccount, test } from "./support/test";

const RUN = Date.now().toString(36);
const HEADING = "00000000-0000-4000-8000-00000000e001";
/** The words the client writes in place of the heading's. */
const WORDS = `Spring offers ${RUN}`;

/** What each held control says, from the editor's glossary. */
const LAYOUT_REASON =
  "Your role can change words and images. Ask your designer to change the layout.";
const STRUCTURE_REASON =
  "Your role can change words and images. Ask your designer to add or move blocks.";
const CODE_REASON =
  "Your role can't edit code. Ask your designer to change it.";

/** A page holding one heading, made by the super-admin. */
async function savePage(api: APIRequestContext): Promise<string> {
  return createEntry(api, "pages", {
    title: `Client page ${RUN}`,
    slug: `client-page-${RUN}`,
    content: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: HEADING,
          type: "core/heading",
          version: 1,
          props: { text: "Welcome", level: "h2" },
        },
      ],
    },
  });
}

const canvas = (page: Page) => page.getByRole("region", { name: "Canvas" });
const bar = (page: Page) => page.locator('header[aria-label="Editor actions"]');
const inspector = (page: Page) => page.getByRole("complementary").last();

// One client for the whole file: signing in spends the auth budget.
test.describe.configure({ mode: "serial", timeout: 180_000 });

let admin: APIRequestContext;
let client: LimitedUser;
let page: Page;
let pageId: string;

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  // May edit pages, change words and images, and nothing else of the
  // builder's; Can edit, so not Can publish.
  client = await signInAsLimitedUser(browser, admin, baseURL, [
    "read-pages",
    "update-pages",
    "edit-page-builder-content",
  ]);
  pageId = await savePage(admin);
  page = await client.context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  await client?.context.close();
  await admin?.dispose();
});

test.describe("a client who may change words and images", () => {
  test("edits and saves the heading's words, with Hide on and the HTML id held with the reason", async () => {
    await gotoAdmin(page, `/collections/pages/${pageId}/builder?field=content`);
    await expect(canvas(page)).toBeVisible({ timeout: 60_000 });
    await expect(await block(page, HEADING)).toBeVisible({ timeout: 30_000 });
    await clickBlock(page, HEADING);
    await expect(
      inspector(page).getByRole("tab", { name: "Advanced" })
    ).toBeVisible();

    // The words: the Content tab's field is theirs, and the change saves.
    const text = inspector(page).getByRole("textbox", { name: "Text" });
    await expect(text).toBeEnabled();
    await replaceWords(text, WORDS);
    await text.press("Tab");
    await expect(await block(page, HEADING)).toContainText(WORDS);
    await pressSave(page);
    await expect(
      bar(page).getByRole("button", { name: "Saved", exact: true })
    ).toBeVisible({ timeout: 30_000 });
    // Stored: the page read back holds the new words.
    await expect
      .poll(
        async () => {
          const read = await admin.get(
            `/admin/api/collections/pages/entries/${pageId}?draft=true&status=all`
          );
          return JSON.stringify(await read.json()).includes(WORDS);
        },
        { timeout: 30_000 }
      )
      .toBe(true);

    // Advanced: Hide on is layout, the HTML id is code.
    await inspector(page).getByRole("tab", { name: "Advanced" }).click();
    await expect(
      inspector(page)
        .getByRole("button", { name: /^Hide on / })
        .first()
    ).toBeDisabled();
    await expect(inspector(page).getByText(LAYOUT_REASON)).toBeVisible();
    // The HTML section, folded until it is opened.
    await inspector(page).getByRole("button", { name: "HTML" }).click();
    await expect(inspector(page).getByLabel("Anchor (ID)")).toBeDisabled();
    await expect(inspector(page).getByText(CODE_REASON)).toBeVisible();
  });

  test("is refused deleting the block, with the reason, and the block stays", async () => {
    await clickBlock(page, HEADING);
    await page.keyboard.press("Delete");
    await expect(page.getByText(STRUCTURE_REASON).first()).toBeVisible();
    await expect(await block(page, HEADING)).toBeVisible();
  });

  test("is offered a draft's save rather than Publish, which the role can't do", async () => {
    await expect(
      bar(page).getByRole("button", { name: "Publish", exact: true })
    ).toHaveCount(0);
    await expect(
      // "Saved" while nothing is unsaved, "Save draft" once something is.
      bar(page).getByRole("button", { name: /^Save(d| draft)?$/ })
    ).toBeVisible();
  });
});
