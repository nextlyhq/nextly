/**
 * Someone whose role may read pages but not update them opens a page from
 * Pages in the page editor, marked "View only", as everyone else does,
 * rather than in the form: both views, Preview, and no tool that edits (no
 * left bar, inspector, undo, search, Save or Publish). Opening it takes no
 * lock, so an editor keeps editing, and the server still refuses the
 * reader's write.
 *
 * @module tests/builder-view-only.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { block, clickBlock } from "./canvas/editor-driver";
import { gotoAdmin } from "./support/admin";
import { signInAsLimitedUser, type LimitedUser } from "./support/limited-user";
import { createEntry } from "./support/runtime-collection";
import { fileAccount, test } from "./support/test";

const RUN = Date.now().toString(36);
const TITLE = `View only ${RUN}`;
const HEADING = "00000000-0000-4000-8000-00000000f001";

/** The words the mark gives as its reason, for someone's access. */
const ACCESS_REASON =
  "Your access lets you view this page, but not change it. If you need to change it, ask an admin.";

/** A draft page holding one heading. */
async function savePage(api: APIRequestContext): Promise<string> {
  return createEntry(api, "pages", {
    title: TITLE,
    slug: `view-only-${RUN}`,
    status: "draft",
    content: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: HEADING,
          type: "core/heading",
          version: 1,
          props: { text: "Read me", level: "h2" },
        },
      ],
    },
  });
}

/** The builder's address for a page, on the page's own field. */
const builderAt = (id: string) =>
  new RegExp(`/admin/collections/pages/${id}/builder\\?field=content`);

const canvas = (page: Page) => page.getByRole("region", { name: "Canvas" });
/**
 * The editor's top bar, by its own name. A `<header>` inside the admin's
 * main area is no banner landmark, so it is found as the element it is.
 */
const bar = (page: Page) => page.locator('header[aria-label="Editor actions"]');
const viewOnly = (page: Page) => page.getByTestId("builder-view-only");

// One reader for the whole file: signing in spends the auth budget.
test.describe.configure({ mode: "serial", timeout: 180_000 });

let admin: APIRequestContext;
let reader: LimitedUser;
let page: Page;
let pageId: string;
/** Every claim of a document lock the reader's page asks the server for. */
const claims: string[] = [];

test.beforeAll(async ({ browser, playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error("[e2e] No baseURL configured.");
  admin = await playwright.request.newContext({
    baseURL,
    storageState: await fileAccount(baseURL, testInfo),
  });
  reader = await signInAsLimitedUser(browser, admin, baseURL, ["read-pages"]);
  pageId = await savePage(admin);
  page = await reader.context.newPage();
  // Watched from the first request, so a claim made and let go again while
  // the editor settles is seen, not only one still held at the end.
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && pathname === "/admin/api/document-lock")
      claims.push(request.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  await reader?.context.close();
  await admin?.dispose();
});

test.describe("a page someone may only read", () => {
  test("opens from Pages in the page editor, marked View only, with no tool that edits", async () => {
    await gotoAdmin(page, "/collections/pages");
    const row = page
      .getByRole("table", { name: "Entries table" })
      .getByRole("link", { name: TITLE, exact: true });
    await row.click();
    await expect(page).toHaveURL(builderAt(pageId));
    await expect(canvas(page)).toBeVisible({ timeout: 60_000 });
    await expect(await block(page, HEADING)).toBeVisible({ timeout: 60_000 });

    // The bar is there, so every absence below is measured against it.
    await expect(bar(page)).toBeVisible();
    // The mark, with its reason.
    await expect(viewOnly(page)).toBeVisible();
    await expect(viewOnly(page)).toContainText("View only");
    await expect(viewOnly(page)).toHaveAttribute("title", ACCESS_REASON);

    // Nothing that edits the page.
    await expect(
      page.getByRole("navigation", { name: "Editor panels" })
    ).toHaveCount(0);
    for (const name of [
      "Left panel",
      "Right panel",
      /^Undo/,
      /^Redo/,
      /^Search/,
      /^Save/,
      /^Publish/,
    ]) {
      await expect(bar(page).getByRole("button", { name })).toHaveCount(0);
    }
    // Looking around still works: Preview, and selecting a block, which
    // draws no toolbar to edit it with.
    await expect(
      bar(page)
        .getByRole("button", { name: /^Preview/ })
        .first()
    ).toBeVisible();
    // A page placing no component warns of no component it cannot read.
    await expect(page.getByText(/components could not be loaded/)).toHaveCount(
      0
    );
    // The bottom bar names only what works: no typing, no command search.
    await expect(
      page.getByText("Click a block to select it", { exact: true })
    ).toBeVisible();
    await clickBlock(page, HEADING);
    await expect(page.getByRole("toolbar", { name: /block/i })).toHaveCount(0);
  });

  test("reads the page's fields in Details, still View only", async () => {
    await bar(page)
      .getByRole("group", { name: "View" })
      .getByRole("button", { name: "Details" })
      .click();
    await expect(page).toHaveURL(/[?&]view=details/);
    const title = page.getByRole("textbox", { name: "Title" }).first();
    await expect(title).toHaveValue(TITLE);
    await expect(title).not.toBeEditable();
    await expect(viewOnly(page)).toBeVisible();

    await bar(page)
      .getByRole("group", { name: "View" })
      .getByRole("button", { name: "Page" })
      .click();
    await expect(canvas(page)).toBeVisible();
  });

  test("takes no lock, so an editor can claim the page while it is open", async () => {
    // The reader's page never asked for one, through every step above.
    expect(claims).toEqual([]);
    const document = {
      scopeKind: "collection",
      slug: "pages",
      entryId: pageId,
    } as const;
    const read = await admin.get(
      `/admin/api/document-lock?${new URLSearchParams({ ...document })}`
    );
    expect(read.ok(), await read.text()).toBe(true);
    expect(((await read.json()) as { holder: unknown }).holder).toBeNull();

    const claimed = await admin.post("/admin/api/document-lock", {
      data: { ...document, takeover: false, requestAccess: false },
    });
    expect(claimed.ok(), await claimed.text()).toBe(true);
    const { item } = (await claimed.json()) as {
      item: { status: string; claimToken?: string };
    };
    expect(item.status).toBe("acquired");
    const released = await admin.delete("/admin/api/document-lock", {
      data: { ...document, claimToken: item.claimToken },
    });
    expect(released.ok(), await released.text()).toBe(true);
  });

  test("is refused a write by the server, as before", async () => {
    const write = await reader.context.request.patch(
      `/admin/api/collections/pages/entries/${pageId}`,
      { data: { title: `${TITLE} changed`, _overwrite: true } }
    );
    expect(write.status()).toBe(403);
    // CONTROL: the same write as the editor lands.
    const control = await admin.patch(
      `/admin/api/collections/pages/entries/${pageId}`,
      { data: { title: TITLE, _overwrite: true } }
    );
    expect(control.ok(), await control.text()).toBe(true);
  });
});
