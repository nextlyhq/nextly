/**
 * A collection template started from "Article", on the playground's Posts,
 * whose posts are written either with the standard editor (rich text) or
 * with the Page Builder (blocks), on the dev server.
 *
 * 1. The create fills the template once with Posts' own fields connected:
 *    the date, the title, the featured image and both bodies, and says so.
 * 2. Published, each post's page draws its own body only: a rich-text post
 *    its rich text, a blocks post its blocks, though each also holds words
 *    in the other field.
 * 3. In the builder, the Previewing picker draws each post's title and body.
 *
 * Posts has one template, so this file holds the lock that guards it, starts
 * each test with none, and leaves none behind, nor the posts it made.
 *
 * @module tests/article-template-start.spec
 */
import {
  expect,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import { test } from "./support/test";

// Shares state with other specs; see support/locks.ts for what each lock guards.
test.describe.configure({ mode: "serial", lock: [LOCK.postsTemplate] });

const API = "/admin/api";
const ACTIONS = `${API}/plugins/@nextlyhq/plugin-page-builder/templates/actions`;
const TEMPLATES = `${API}/collections/templates/entries`;

/** A run's own stamp, so what a test looks for is its own. */
const stamp = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A template action, with the session's CSRF token, as the admin sends. */
async function templateAction(
  api: APIRequestContext,
  action: Record<string, unknown>
): Promise<APIResponse> {
  const csrf = await api.get(`${API}/auth/csrf`);
  const { token } = (await csrf.json()) as { token: string };
  return api.post(ACTIONS, {
    headers: { "x-csrf-token": token, origin: new URL(csrf.url()).origin },
    data: { action },
  });
}

/** Posts' template as stored, in any state, or undefined for none. */
async function postsTemplate(
  api: APIRequestContext
): Promise<{ id: string; content?: unknown } | undefined> {
  const found = await api.get(
    `${TEMPLATES}?where[collection][equals]=posts&status=all&limit=1`
  );
  expect(found.ok(), await found.text()).toBe(true);
  return ((await found.json()) as { items: { id: string }[] }).items[0];
}

/** Leave Posts with no template, deleting the one an earlier file left. */
async function noPostsTemplate(api: APIRequestContext): Promise<void> {
  const held = await postsTemplate(api);
  if (held === undefined) return;
  const removed = await templateAction(api, {
    kind: "delete-template",
    id: held.id,
  });
  expect(removed.ok(), `removing the template: ${removed.status()}`).toBe(true);
}

/** A rich-text value of one paragraph. */
const richText = (words: string) => ({
  root: {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", text: words }] },
    ],
  },
});

/** A blocks value of one Text block. */
const blocksOf = (id: string, words: string) => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id, type: "core/text", version: 1, props: { text: words } }],
});

/** The posts this file made, deleted after each test, a failed one included. */
const made: string[] = [];

/** A published post, written with `editorMode`, holding words in both bodies. */
async function publishedPost(
  api: APIRequestContext,
  post: {
    title: string;
    slug: string;
    editorMode: "standard" | "page-builder";
    rich: string;
    blocks: string;
  }
): Promise<string> {
  const created = await api.post(`${API}/collections/posts/entries`, {
    data: {
      title: post.title,
      slug: post.slug,
      status: "published",
      editorMode: post.editorMode,
      publishedAt: "2026-03-14",
      content: richText(post.rich),
      sections: blocksOf(crypto.randomUUID(), post.blocks),
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = ((await created.json()) as { item: { id: string } }).item.id;
  made.push(id);
  return id;
}

/** A path's HTML as an anonymous visitor gets it. */
async function pageText(api: APIRequestContext, path: string): Promise<string> {
  const response = await api.get(path, { headers: { cookie: "" } });
  expect(response.status(), path).toBe(200);
  return await response.text();
}

/** The Previewing strip's chip. */
function chip(page: Page) {
  return page.locator(".nx-preview-strip__chip");
}

/** Preview the post titled `title`, found through the picker's search. */
async function previewPost(page: Page, mark: string, title: string) {
  await chip(page).click();
  await page.getByPlaceholder("Search posts").fill(mark);
  await page.getByRole("option").filter({ hasText: title }).click();
  await expect(chip(page)).toHaveAccessibleName(
    `Previewing ${title}, published`,
    { timeout: 30_000 }
  );
}

test.afterEach(async ({ page }) => {
  // Every step is tried whatever an earlier one did, and what failed is
  // said once all have run, so one failure leaves nothing else behind.
  const failed: string[] = [];
  try {
    await noPostsTemplate(page.request);
  } catch (error) {
    failed.push(`removing the template: ${String(error)}`);
  }
  for (const id of made.splice(0)) {
    try {
      const removed = await page.request.delete(
        `${API}/collections/posts/entries/${id}`
      );
      if (!removed.ok()) {
        failed.push(`removing post ${id}: ${removed.status()}`);
      }
    } catch (error) {
      failed.push(`removing post ${id}: ${String(error)}`);
    }
  }
  expect(failed, "every cleanup step succeeds").toEqual([]);
});

test("an Article template connects Posts' fields, and each post draws its own body", async ({
  page,
}) => {
  // The dev server compiles the post page and the builder on first use.
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = page.request;
  await gotoAdmin(page, "/");
  await noPostsTemplate(api);

  const mark = `AS${stamp()}`;
  const rich = {
    title: `${mark} Written with rich text`,
    slug: `${mark.toLowerCase()}-rich`,
    editorMode: "standard" as const,
    rich: `${mark} the rich-text body`,
    blocks: `${mark} blocks the rich post does not use`,
  };
  const blocks = {
    title: `${mark} Built with blocks`,
    slug: `${mark.toLowerCase()}-blocks`,
    editorMode: "page-builder" as const,
    rich: `${mark} rich text the blocks post does not use`,
    blocks: `${mark} the blocks body`,
  };
  await publishedPost(api, rich);
  await publishedPost(api, blocks);

  // 1. The create says what Article connects, and stores it connected.
  const made = await templateAction(api, {
    kind: "create-template",
    collection: "posts",
    start: "article",
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { item } = (await made.json()) as {
    item: { start: string; connects: string[]; template: { id: string } };
  };
  expect(item.start).toBe("article");
  expect(item.connects).toEqual(["title", "image", "date", "body"]);
  const stored = JSON.stringify((await postsTemplate(api))?.content);
  for (const field of ["publishedAt", "title", "featuredImage", "content"]) {
    expect(stored).toContain(`"$bind":"${field}"`);
  }
  expect(stored).toContain('"field":"sections"');

  // 2. Published, each post's page draws its own body, and not the other.
  const published = await templateAction(api, {
    kind: "publish-template",
    id: item.template.id,
  });
  expect(published.ok(), await published.text()).toBe(true);
  const richPage = await pageText(api, `/blog/${rich.slug}`);
  expect(richPage).toContain(rich.title);
  expect(richPage).toContain(rich.rich);
  expect(richPage).toContain("March 14, 2026");
  expect(richPage).not.toContain(rich.blocks);
  const blocksPage = await pageText(api, `/blog/${blocks.slug}`);
  expect(blocksPage).toContain(blocks.title);
  expect(blocksPage).toContain(blocks.blocks);
  expect(blocksPage).not.toContain(blocks.rich);

  // 3. The builder previews each post with its own title and body.
  await gotoAdmin(
    page,
    `/collections/templates/${item.template.id}/builder?field=content`
  );
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  const frame = canvasFrame(page);
  await previewPost(page, mark, blocks.title);
  await expect(
    frame.getByRole("heading", { level: 1, name: blocks.title })
  ).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText(blocks.blocks)).toBeVisible();
  await previewPost(page, mark, rich.title);
  await expect(
    frame.getByRole("heading", { level: 1, name: rich.title })
  ).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByText(rich.rich)).toBeVisible();
});
