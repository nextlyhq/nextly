/**
 * A shared preview shows the draft it was made for, to anyone holding the
 * link, signed out, and nothing else changes for them.
 *
 * - A post drawn through its collection's template, never published: its
 *   link shows the post's draft, its title in the template's heading.
 * - A page never published: its link shows the page's draft.
 * - A published post shows as published before any link, after a page's
 *   link and after a post's link, in that same browser: a preview reaches the
 *   one document it was made for, never the paths others hold.
 * - A visitor with no link sees only published content: the draft post's
 *   address answers not found.
 *
 * Asserted on what each page SHOWS after the link's redirect, not on the
 * redirect alone, and each softly, so one failing page still lets the others
 * be read.
 *
 * @module tests/share-preview-shows-the-draft.spec
 */
import {
  expect,
  type APIRequestContext,
  type Browser,
  type Page,
} from "@playwright/test";

import { LOCK } from "./support/locks";
import { test } from "./support/test";

// The posts template is shared with other files, and so is the site address.
test.describe.configure({ lock: [LOCK.postsTemplate, LOCK.landingPage] });

const PLUGIN = "/admin/api/plugins/@nextlyhq/plugin-page-builder";
const TEMPLATES = "/admin/api/collections/templates/entries";

/** The posts template: one heading bound to the post's title. */
const POST_DESIGN = {
  formatVersion: 1,
  kind: "template",
  nodes: [
    {
      id: "00000000-0000-4000-8000-0000002931a1",
      type: "core/heading",
      version: 1,
      props: { text: "Post title", level: "h1" },
      bindings: { text: { $bind: "title" } },
    },
  ],
};

const stamp = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** The CSRF token and origin a cookie-signed write to a plugin route needs. */
async function writeHeaders(
  api: APIRequestContext
): Promise<Record<string, string>> {
  const csrf = await api.get("/admin/api/auth/csrf");
  const { token } = (await csrf.json()) as { token: string };
  return { "x-csrf-token": token, origin: new URL(csrf.url()).origin };
}

/** The posts template, made or found, with this file's design, published. */
async function publishedPostsTemplate(api: APIRequestContext): Promise<void> {
  const created = await api.post(`${PLUGIN}/templates/actions`, {
    data: { action: { kind: "create-template", collection: "posts" } },
    headers: await writeHeaders(api),
  });
  let id: string | undefined;
  if (created.ok()) {
    const body = (await created.json()) as {
      item?: { template?: { id?: string } };
      template?: { id?: string };
    };
    id = body.item?.template?.id ?? body.template?.id;
  }
  if (id === undefined) {
    // A collection has one template: an earlier file made it.
    const found = await api.get(
      `${TEMPLATES}?where[collection][equals]=posts&limit=1`
    );
    expect(found.ok(), await found.text()).toBe(true);
    const { items } = (await found.json()) as { items: { id: string }[] };
    id = items[0]?.id;
  }
  if (id === undefined) throw new Error("[e2e] No posts template.");
  const saved = await api.patch(`${TEMPLATES}/${id}`, {
    data: { content: POST_DESIGN, status: "published", _overwrite: true },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
}

/** A post of this run in `status`; its id and address. */
async function post(
  api: APIRequestContext,
  title: string,
  status: "draft" | "published"
): Promise<{ id: string; path: string }> {
  const slug = `share-shows-${stamp()}`;
  const made = await api.post("/admin/api/collections/posts/entries", {
    data: { title, slug, status },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { item } = (await made.json()) as { item: { id: string } };
  return { id: item.id, path: `/blog/${slug}` };
}

/** A page of this run, never published, whose heading says `words`. */
async function draftPage(
  api: APIRequestContext,
  words: string
): Promise<{ id: string; path: string }> {
  const slug = `share-shows-${stamp()}`;
  const made = await api.post("/admin/api/collections/pages/entries", {
    data: {
      title: words,
      slug,
      status: "draft",
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "00000000-0000-4000-8000-0000002931b1",
            type: "core/heading",
            version: 1,
            props: { text: words, level: "h1" },
          },
        ],
      },
    },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { item } = (await made.json()) as { item: { id: string } };
  return { id: item.id, path: `/${slug}` };
}

/** A preview link to one entry, as Share a preview makes it. */
async function linkTo(
  api: APIRequestContext,
  collection: string,
  entryId: string
): Promise<string> {
  const made = await api.post("/admin/api/preview-links", {
    data: { collection, entryId, ttlSeconds: 3600 },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { item } = (await made.json()) as { item: { url: string | null } };
  if (item.url === null) throw new Error("[e2e] The link has no address.");
  return item.url;
}

/** A browser with no session at all: a visitor the link was sent to. */
async function visitor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  return await context.newPage();
}

/** The page's main heading. */
const heading = (page: Page) => page.locator("h1").first();

test.describe("a shared preview, opened signed out", () => {
  test.describe.configure({ timeout: 180_000 });

  test("shows a template post's draft, a page's draft, and only them", async ({
    page,
    browser,
    baseURL,
  }) => {
    const api = page.request;
    const site = await api.patch("/admin/api/general-settings", {
      data: { siteUrl: baseURL },
    });
    expect(site.ok(), `saving the site URL: ${site.status()}`).toBe(true);
    await publishedPostsTemplate(api);
    const run = stamp();
    const live = await post(api, `Live post ${run}`, "published");
    const draft = await post(api, `Draft post ${run}`, "draft");
    const draftOne = await draftPage(api, `Draft page ${run}`);
    // Drafts no link is made for: a preview of another document must never
    // show them at their own paths.
    const otherPost = await post(api, `Other draft post ${run}`, "draft");
    const otherPage = await draftPage(api, `Other draft page ${run}`);

    // A visitor with no link: the published post as published, and the
    // draft post nowhere.
    const fresh = await visitor(browser);
    await fresh.goto(live.path);
    await expect.soft(heading(fresh)).toHaveText(`Live post ${run}`);
    await fresh.goto(draft.path);
    await expect.soft(heading(fresh)).not.toHaveText(`Draft post ${run}`);
    await fresh.context().close();

    // The post's link shows the post's draft; the published post still
    // shows after it.
    const postViewer = await visitor(browser);
    await postViewer.goto(await linkTo(api, "posts", draft.id));
    await expect.soft(heading(postViewer)).toHaveText(`Draft post ${run}`);
    await postViewer.goto(live.path);
    await expect.soft(heading(postViewer)).toHaveText(`Live post ${run}`);
    // Only that post's draft: another post's and a page's stay unseen.
    await postViewer.goto(otherPost.path);
    await expect
      .soft(heading(postViewer))
      .not.toHaveText(`Other draft post ${run}`);
    await postViewer.goto(otherPage.path);
    await expect
      .soft(heading(postViewer))
      .not.toHaveText(`Other draft page ${run}`);
    await postViewer.context().close();

    // The page's link shows the page's draft; the published post still
    // shows after it.
    const pageViewer = await visitor(browser);
    await pageViewer.goto(await linkTo(api, "pages", draftOne.id));
    await expect.soft(heading(pageViewer)).toHaveText(`Draft page ${run}`);
    await pageViewer.goto(live.path);
    await expect.soft(heading(pageViewer)).toHaveText(`Live post ${run}`);
    // And the link reaches its own page only: another page's draft and a
    // post's draft stay unseen at their own paths.
    await pageViewer.goto(otherPage.path);
    await expect
      .soft(heading(pageViewer))
      .not.toHaveText(`Other draft page ${run}`);
    await pageViewer.goto(draft.path);
    await expect.soft(heading(pageViewer)).not.toHaveText(`Draft post ${run}`);
    await pageViewer.context().close();
  });
});
