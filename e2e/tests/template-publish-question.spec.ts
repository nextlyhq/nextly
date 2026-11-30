/**
 * Publishing the playground's Posts template from the builder, on the dev
 * server: before anything goes live, the question says how many published
 * posts get pages at /blog/…, from the publish's own dry run; and confirmed,
 * the template is published and a post is drawn with it at its address. A
 * later publish's words are the question's component tests'.
 *
 * Posts has one template, so this file holds the lock that guards it, starts
 * with none, and leaves none behind, nor the posts it made.
 *
 * @module tests/template-publish-question.spec
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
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
  action: Record<string, unknown>,
  dryRun = false
) {
  const csrf = await api.get(`${API}/auth/csrf`);
  const { token } = (await csrf.json()) as { token: string };
  return api.post(ACTIONS, {
    headers: { "x-csrf-token": token, origin: new URL(csrf.url()).origin },
    data: { action, ...(dryRun ? { dryRun } : {}) },
  });
}

/** Posts' template as stored, in any state, or undefined for none. */
async function postsTemplate(
  api: APIRequestContext
): Promise<{ id: string; status?: string } | undefined> {
  const found = await api.get(
    `${TEMPLATES}?where[collection][equals]=posts&status=all&limit=1`
  );
  expect(found.ok(), await found.text()).toBe(true);
  return ((await found.json()) as { items: { id: string; status?: string }[] })
    .items[0];
}

/** The posts this file made, deleted after each test. */
const made: string[] = [];

test.afterEach(async ({ page }) => {
  // Every step is tried whatever an earlier one did, and what failed is
  // said once all have run.
  const failed: string[] = [];
  // A lookup that failed is a failure, not "no template".
  const held = await postsTemplate(page.request).catch(() => {
    failed.push("finding the template");
    return undefined;
  });
  if (held !== undefined) {
    const removed = await templateAction(page.request, {
      kind: "delete-template",
      id: held.id,
    }).catch(() => null);
    if (removed === null || !removed.ok()) failed.push("removing the template");
  }
  for (const id of made.splice(0)) {
    const removed = await page.request
      .delete(`${API}/collections/posts/entries/${id}`)
      .catch(() => null);
    if (removed === null || !removed.ok()) failed.push(`removing post ${id}`);
  }
  expect(failed, "every cleanup step succeeds").toEqual([]);
});

/** The builder's Publish, in its top bar. */
function publishButton(page: Page) {
  return page
    .locator('[data-topbar="end"]')
    .getByRole("button", { name: "Publish", exact: true });
}

test("a first template publish says how many posts get pages before anything goes live", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const api = page.request;
  await gotoAdmin(page, "/");
  const held = await postsTemplate(api);
  if (held !== undefined) {
    await templateAction(api, { kind: "delete-template", id: held.id });
  }
  const mark = `TP${stamp()}`;
  const slug = `${mark.toLowerCase()}-hello`;
  const created = await api.post(`${API}/collections/posts/entries`, {
    data: { title: `${mark} Hello`, slug, status: "published" },
  });
  expect(created.ok(), await created.text()).toBe(true);
  made.push(((await created.json()) as { item: { id: string } }).item.id);

  const createdTemplate = await templateAction(api, {
    kind: "create-template",
    collection: "posts",
    start: "article",
  });
  expect(createdTemplate.ok(), await createdTemplate.text()).toBe(true);
  const id = (
    (await createdTemplate.json()) as { item: { template: { id: string } } }
  ).item.template.id;

  await gotoAdmin(page, `/collections/templates/${id}/builder?field=content`);
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible({
    timeout: 60_000,
  });
  // The number the dialog must show: the dry run the Publish press itself
  // asks, since other files write posts at the same time.
  const judged = page.waitForResponse(
    response =>
      response.url().endsWith("/templates/actions") &&
      response.request().method() === "POST" &&
      (response.request().postDataJSON() as { dryRun?: boolean }).dryRun ===
        true,
    { timeout: 60_000 }
  );
  await publishButton(page).click();
  const reach = (
    (await (await judged).json()) as {
      item: { publishing: { entries: number } };
    }
  ).item.publishing;
  expect(reach.entries).toBeGreaterThan(0);
  const question = page.getByRole("alertdialog", {
    name: "Publish the Post template?",
  });
  await expect(question).toBeVisible({ timeout: 30_000 });
  await expect(
    question.getByText(
      new RegExp(
        `^${String(reach.entries)} published posts? gets? (a page|pages) at /blog/…$`
      )
    )
  ).toBeVisible();
  // Nothing has gone live while the question is open.
  expect((await postsTemplate(api))?.status).toBe("draft");

  await question.getByRole("button", { name: "Publish" }).click();
  await expect
    .poll(async () => (await postsTemplate(api))?.status, {
      timeout: 30_000,
    })
    .toBe("published");
  const served = await api.get(`/blog/${slug}`, { headers: { cookie: "" } });
  expect(served.status()).toBe(200);
  expect(await served.text()).toContain(`${mark} Hello`);
});
