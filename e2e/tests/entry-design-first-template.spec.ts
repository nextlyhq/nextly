/**
 * A collection's first template, started from the "Design how each post
 * looks" dialog in a real browser on the dev server.
 *
 * 1. From a post's Design card, each start (Article and Blank) opens the
 *    dialog with the address Posts' code sets, read-only, and "Create and
 *    open builder" makes a draft template and opens it previewing that post,
 *    not the most recent one.
 * 2. From the builder's Pages panel, "+ Design how each post looks" (or,
 *    beside other templates, "+ New collection template") opens the same
 *    dialog for Posts, and the template opens previewing the most recent
 *    post.
 *
 * Posts has one template, so this file holds the lock that guards it, starts
 * each test with none, and leaves none behind: a template made here is a
 * draft no other file relies on.
 *
 * @module tests/entry-design-first-template.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.postsTemplate] });

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const TEMPLATES = `${API}/collections/templates/entries`;

/** A run's own stamp, so what a test looks for is its own. */
const stamp = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A plugin route write, with the session's CSRF token, as the admin sends. */
async function writePlugin(
  api: APIRequestContext,
  path: string,
  data: unknown
) {
  const csrf = await api.get(`${API}/auth/csrf`);
  const { token } = (await csrf.json()) as { token: string };
  return api.post(`${PLUGIN}${path}`, {
    headers: { "x-csrf-token": token, origin: new URL(csrf.url()).origin },
    data,
  });
}

/** Posts' template as stored, in any state, or undefined for none. */
async function postsTemplate(
  api: APIRequestContext
): Promise<{ id: string; status?: string; content?: unknown } | undefined> {
  const found = await api.get(
    `${TEMPLATES}?where[collection][equals]=posts&status=all&limit=1`
  );
  expect(found.ok(), await found.text()).toBe(true);
  const { items } = (await found.json()) as {
    items: { id: string; status?: string; content?: unknown }[];
  };
  return items[0];
}

/** Leave Posts with no template, deleting the one an earlier file left. */
async function noPostsTemplate(api: APIRequestContext): Promise<void> {
  const held = await postsTemplate(api);
  if (held === undefined) return;
  const removed = await writePlugin(api, "/templates/actions", {
    action: { kind: "delete-template", id: held.id },
  });
  expect(removed.ok(), `removing the template: ${removed.status()}`).toBe(true);
}

/** A published post of this run, by its id and title. */
async function publishedPost(
  api: APIRequestContext,
  title: string
): Promise<string> {
  const created = await api.post(`${API}/collections/posts/entries`, {
    data: { title, slug: `first-template-${stamp()}`, status: "published" },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

/** The dialog, once open. */
function dialogOf(page: Page) {
  return page.getByRole("dialog", { name: "Design how each post looks" });
}

/** The Previewing strip's chip, naming the post the template is drawn with. */
function previewChip(page: Page) {
  return page.getByRole("button", { name: /^Previewing / });
}

test.afterEach(async ({ page }) => {
  await noPostsTemplate(page.request);
});

for (const start of ["Article", "Blank"] as const) {
  test(`from a post's Design card, ${start} makes a draft previewing that post`, async ({
    page,
  }) => {
    // The dev server compiles the entry screen and the builder on first use.
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await noPostsTemplate(page.request);
    const title = `First template ${start} ${stamp()}`;
    const postId = await publishedPost(page.request, title);
    // A newer post, so the most recent one is not the post the dialog was
    // opened from: the builder previews the one it came from.
    await publishedPost(page.request, `Newer post ${stamp()}`);
    await gotoAdmin(page, `/collections/posts/${postId}`);

    const show = page.getByRole("button", { name: "Show document panel" });
    if (await show.isVisible()) await show.click();
    await page
      .getByRole("button", { name: "Design how each post looks" })
      .click();

    const dialog = dialogOf(page);
    await expect(dialog).toBeVisible();
    // Posts' address is set in code: read-only, and said so.
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(
      dialog.getByText(
        "Each post gets a page at /blog/<post address>. Set in code by your developer."
      )
    ).toBeVisible();
    // Posts has a title field, so Article is chosen.
    await expect(dialog.getByRole("radio", { name: /^Article/ })).toBeChecked();
    // Nothing is made until the author confirms.
    expect(await postsTemplate(page.request)).toBeUndefined();

    await dialog.getByRole("radio", { name: new RegExp(`^${start}`) }).click();
    await dialog
      .getByRole("button", { name: "Create and open builder" })
      .click();

    await expect(page).toHaveURL(/\/collections\/templates\/[^/]+\/builder/, {
      timeout: 60_000,
    });
    await expect(previewChip(page)).toHaveAccessibleName(
      `Previewing ${title}, published`,
      { timeout: 60_000 }
    );
    const made = await postsTemplate(page.request);
    expect(made?.status).toBe("draft");
  });
}

test("from the Pages panel, a first template previews the most recent post", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await noPostsTemplate(page.request);
  const pageCreated = await page.request.post(
    `${API}/collections/pages/entries`,
    {
      data: {
        title: `First template panel ${stamp()}`,
        slug: `first-template-panel-${stamp()}`,
        status: "published",
        content: { formatVersion: 1, kind: "page", nodes: [] },
      },
    }
  );
  expect(pageCreated.ok(), await pageCreated.text()).toBe(true);
  const pageId = ((await pageCreated.json()) as { item: { id: string } }).item
    .id;
  const newest = `Newest post ${stamp()}`;
  await publishedPost(page.request, newest);

  await gotoAdmin(page, `/collections/pages/${pageId}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const pagesItem = page
    .getByRole("navigation", { name: "Editor panels" })
    .getByRole("button", { name: "Pages" });
  if ((await pagesItem.getAttribute("aria-pressed")) !== "true") {
    await pagesItem.click();
  }
  // With no template at all the group offers each collection by its own
  // button; beside other files' templates, from its New collection template
  // menu. Either opens the same dialog.
  const offer = page.getByRole("button", {
    name: "Design how each post looks",
  });
  const menu = page.getByRole("button", { name: "New collection template" });
  await expect(offer.or(menu).first()).toBeVisible({ timeout: 30_000 });
  if (await offer.isVisible()) {
    await offer.click();
  } else {
    await menu.click();
    await page.getByRole("menuitem", { name: "Posts", exact: true }).click();
  }

  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  // The list the editor is answered with as the template opens. Other files
  // write posts at the same time, so the most recent post is whichever that
  // answer puts first, which this file's own newest post is among.
  const listed = page.waitForResponse(
    response =>
      response.url().includes(`${PLUGIN}/template-preview/entries`) &&
      response.request().method() === "POST",
    { timeout: 90_000 }
  );
  await dialog.getByRole("button", { name: "Create and open builder" }).click();

  await expect(page).toHaveURL(/\/collections\/templates\/[^/]+\/builder/, {
    timeout: 60_000,
  });
  const { items } = (await (await listed).json()) as {
    items: { title: string; status: string }[];
  };
  expect(items.map(item => item.title)).toContain(newest);
  const [mostRecent] = items;
  if (mostRecent === undefined) throw new Error("[e2e] No post was listed.");
  // No post was remembered for it: the most recent post.
  await expect(previewChip(page)).toHaveAccessibleName(
    `Previewing ${mostRecent.title}, ${mostRecent.status}`,
    { timeout: 60_000 }
  );
  const made = await postsTemplate(page.request);
  expect(made?.status).toBe("draft");
});
