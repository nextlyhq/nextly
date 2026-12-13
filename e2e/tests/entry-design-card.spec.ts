/**
 * A post's Design card at 1280px, laid out by a real browser.
 *
 * A post drawn by the Posts collection template shows the card in the
 * document panel: one line with the template's name, its other actions in the
 * card's menu. Its Preview opens the post's preview beside the form and folds the
 * panel, the same as the document bar's Preview: the split opens, the panel
 * leaves the screen, and the bar's own Preview reads open. The pane leaves the
 * editor under 600px wide, so the bar has folded its Preview into the
 * document's menu by then, where it offers to hide the pane.
 *
 * The card's "Open the … template" opens the template in the builder
 * previewing the post it was opened from, not the most recent one, under the
 * template's bar saying how many posts an edit reaches.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { mainMenuRow } from "./support/document-bar";
import { LOCK } from "./support/locks";
import { freeDocumentAt, test } from "./support/test";

// Posts have one template, which other files create, design, preview and
// delete: hold it while this file publishes and reads it.
test.describe.configure({ lock: [LOCK.postsTemplate] });

const API = "/admin/api";
const TEMPLATES = `${API}/collections/templates/entries`;
const ACTIONS = `${API}/plugins/@nextlyhq/plugin-page-builder/templates/actions`;

/** The CSRF token and origin a cookie-signed write to a plugin route needs. */
async function pluginWriteHeaders(
  api: APIRequestContext
): Promise<Record<string, string>> {
  const csrf = await api.get(`${API}/auth/csrf`);
  const { token } = (await csrf.json()) as { token: string };
  return { "x-csrf-token": token, origin: new URL(csrf.url()).origin };
}

/** The site's address, which a preview is built on. */
async function useThisSite(page: Page, baseURL: string): Promise<void> {
  const saved = await page.request.patch(`${API}/general-settings`, {
    data: { siteUrl: baseURL },
  });
  expect(saved.ok(), `saving the site URL: ${saved.status()}`).toBe(true);
}

/**
 * Makes sure Posts has its one template, published, and answers its title
 * with a step that sets it back to a draft when this file published it.
 *
 * Never deleted, even when this file made it: a collection has one template,
 * and another file running beside this one may have picked it up as its own
 * by then. A draft template is what a file making it would have left.
 */
async function publishedPostsTemplate(
  api: APIRequestContext
): Promise<{ id: string; title: string; restore: () => Promise<void> }> {
  const made = await api.post(ACTIONS, {
    data: { action: { kind: "create-template", collection: "posts" } },
    headers: await pluginWriteHeaders(api),
  });
  const found = await api.get(
    // Drafts too: a template is made as a draft.
    `${TEMPLATES}?where[collection][equals]=posts&status=all&limit=1`
  );
  expect(found.ok(), await found.text()).toBe(true);
  const { items } = (await found.json()) as {
    items: { id: string; title: string; status?: string }[];
  };
  const template = items[0];
  // The control: whichever spec made it, Posts has one.
  expect(
    template,
    `Posts has no template: ${made.status()} ${await made.text()}`
  ).toBeDefined();
  const { id, title } = template!;
  const wasPublished = template!.status === "published";
  // `_overwrite`, so the status moves on the stored row rather than into a
  // working draft beside it.
  const setStatus = async (status: "draft" | "published") => {
    const saved = await api.patch(`${TEMPLATES}/${id}`, {
      data: { status, _overwrite: true },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  };
  if (!wasPublished) await setStatus("published");
  return {
    id,
    title,
    restore: async () => {
      if (!wasPublished) await setStatus("draft");
    },
  };
}

/** A published post of this run, by its id. */
async function publishedPost(api: APIRequestContext): Promise<string> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const created = await api.post(`${API}/collections/posts/entries`, {
    data: {
      title: `Design card ${stamp}`,
      slug: `design-card-${stamp}`,
      status: "published",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

test("a post's Design card names its template, and its Preview opens beside the form", async ({
  page,
}, testInfo) => {
  // The dev server compiles the entry screen and the preview on first use.
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await useThisSite(page, testInfo.project.use.baseURL!);
  const { title, restore } = await publishedPostsTemplate(page.request);
  try {
    const postId = await publishedPost(page.request);
    await gotoAdmin(page, `/collections/posts/${postId}`);

    // At 1280px beside the admin's navigation the editor is under the width
    // the panel docks at, so it floats over the fields, shown when asked for.
    const panel = page.getByRole("complementary", { name: "Document panel" });
    const show = page.getByRole("button", { name: "Show document panel" });
    await expect(show.or(panel)).toBeVisible({ timeout: 30_000 });
    if (await show.isVisible()) await show.click();
    await expect(panel).toBeVisible();
    const card = panel.getByRole("region", { name: "Design", exact: true });
    // One line: the template's name, Preview and View page; giving the post
    // its own design is in the card's ⋯ menu.
    await expect(card).toContainText(`Design: ${title}`);
    await card.getByRole("button", { name: "More design actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: /^Give this post its own design/ })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // The bar's own way to the pane, a row of its main button's menu, which
    // the card's Preview must match: offered, and not yet open.
    await expect(await mainMenuRow(page, "Show preview pane")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-preview-split="open"]')).toHaveCount(0);

    await card.getByRole("button", { name: "Preview", exact: true }).click();

    await expect(page.locator('[data-preview-split="open"]')).toBeVisible();
    await expect(panel).toHaveCount(0);
    // The bar's state is the pane's: its Preview, a row of the main button's
    // menu, now offers to hide it.
    await expect(page.locator("[data-document-editor-frame]")).toHaveAttribute(
      "data-panel-mode",
      "sheet"
    );
    await expect(await mainMenuRow(page, "Hide preview pane")).toBeVisible();
    await page.keyboard.press("Escape");
  } finally {
    await restore();
  }
});

/** A published post of this run with this title, by its id. */
async function postTitled(
  api: APIRequestContext,
  title: string
): Promise<string> {
  const created = await api.post(`${API}/collections/posts/entries`, {
    data: {
      title,
      slug: `design-card-open-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      status: "published",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  return ((await created.json()) as { item: { id: string } }).item.id;
}

test("opening the template from a post's Design card previews that post, under the template's bar", async ({
  page,
}, testInfo) => {
  // The dev server compiles the entry screen and the builder on first use.
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await useThisSite(page, testInfo.project.use.baseURL!);
  const { id, restore } = await publishedPostsTemplate(page.request);
  try {
    // Another file may have held the template open as another author, and a
    // document someone else holds opens read-only, with no bar.
    await freeDocumentAt(
      page.request,
      { scopeKind: "collection", slug: "templates", entryId: id },
      "template"
    );
    const stamp = Date.now().toString(36);
    const title = `Opened from ${stamp}`;
    const postId = await postTitled(page.request, title);
    // A newer post, so the most recent one is not the post the card is on.
    await postTitled(page.request, `Newer than ${stamp}`);
    await gotoAdmin(page, `/collections/posts/${postId}`);

    const panel = page.getByRole("complementary", { name: "Document panel" });
    const show = page.getByRole("button", { name: "Show document panel" });
    await expect(show.or(panel)).toBeVisible({ timeout: 30_000 });
    if (await show.isVisible()) await show.click();
    const card = panel.getByRole("region", { name: "Design", exact: true });
    // The card's one line keeps its actions in its menu.
    await card.getByRole("button", { name: "More design actions" }).click();
    await page
      .getByRole("menuitem", { name: /^Open the .+ template$/ })
      .click();

    await expect(page).toHaveURL(/\/collections\/templates\/[^/]+\/builder/, {
      timeout: 60_000,
    });
    await expect(
      page.getByRole("button", { name: `Previewing ${title}, published` })
    ).toBeVisible({ timeout: 60_000 });
    // One bar: what is edited, how far it reaches, exactly, and the post.
    const bar = page.getByRole("region", { name: /^Editing the .+ template$/ });
    await expect(bar).toContainText(/changes show on \d+ posts? · Previewing/, {
      timeout: 60_000,
    });
    await expect(bar).not.toContainText("at least");
    await expect(page.locator(".nx-preview-strip")).toHaveCount(0);
  } finally {
    await restore();
  }
});
