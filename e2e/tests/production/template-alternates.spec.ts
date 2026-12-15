import {
  expect,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from "@playwright/test";

import { gotoAdmin, tableRow } from "../support/admin";
import { test } from "../support/visible";
import { signIn } from "../support/production-sign-in";

/**
 * Named alternate templates, from the admin to the page a visitor is served,
 * in a PRODUCTION build.
 *
 * Posts get a default template and a second one, an alternate named
 * "Posts · Featured". A post picks the alternate in its Design section, where
 * the template's name is a picker listing the default first; the site then
 * draws that post with it while the other keeps the default, and the list's
 * Design column names it. A post whose own design was kept from before turns
 * it into a template from its Design section, and is drawn as before. The
 * alternate's delete says first how many posts use it, and those posts are
 * drawn with the default after.
 *
 * Templates and posts are written through the API the editor writes with,
 * every page is read as an anonymous visitor, and each text is stamped per
 * run. The Posts templates this spec makes are deleted at its end, the
 * alternates first, since a default is not deleted while it has one.
 *
 * @module tests/production/template-alternates
 */

const API = "/admin/api";
const PLUGIN = `${API}/plugins/@nextlyhq/plugin-page-builder`;
const ACTIONS = `${PLUGIN}/templates/actions`;
const DESIGNS = `${PLUGIN}/templates/entry-designs`;
const TEMPLATES = `${API}/collections/templates/entries`;
const POSTS = `${API}/collections/posts/entries`;

const STAMP = Date.now().toString(36);
const DEFAULT_TITLE = `Posts ${STAMP}`;
const FEATURED_TITLE = `Posts · Featured ${STAMP}`;
const MADE_TITLE = `Posts · Kept ${STAMP}`;
const DEFAULT_HEADING = `Drawn by the default ${STAMP}`;
const FEATURED_HEADING = `Drawn by the featured template ${STAMP}`;
const OWN_HEADING = `Drawn by its own design ${STAMP}`;
const FEATURED_POST = { title: `Featured post ${STAMP}`, slug: `ft-${STAMP}` };
const PLAIN_POST = { title: `Plain post ${STAMP}`, slug: `pl-${STAMP}` };
const KEPT_POST = { title: `Kept post ${STAMP}`, slug: `kp-${STAMP}` };

/** How long a page may take to show a write. */
const WRITE_REFRESH_MS = 12_000;

/** A Posts design: a fixed heading, and the post's title. */
function design(heading: string) {
  return {
    formatVersion: 1,
    kind: "template",
    nodes: [
      {
        id: "design-mark",
        type: "core/heading",
        version: 1,
        props: { text: heading, level: "h2" },
      },
      {
        id: "post-title",
        type: "core/heading",
        version: 1,
        props: { text: "Untitled", level: "h1" },
        bindings: { text: { $bind: "title", fallback: "Untitled" } },
      },
    ],
  };
}

async function idOf(response: APIResponse, what: string): Promise<string> {
  if (!response.ok()) {
    throw new Error(
      `${what} failed: ${response.status()} ${await response.text()}`
    );
  }
  const body = (await response.json()) as {
    item?: { id?: unknown; template?: { id?: unknown } };
  };
  const id = body.item?.template?.id ?? body.item?.id;
  if (typeof id !== "string") {
    throw new Error(`${what} answered no id: ${JSON.stringify(body)}`);
  }
  return id;
}

async function pluginHeaders(page: Page): Promise<Record<string, string>> {
  const csrf = await page.request.get(`${API}/auth/csrf`);
  expect(csrf.ok()).toBe(true);
  const { token } = (await csrf.json()) as { token: string };
  return { "x-csrf-token": token, origin: new URL(page.url()).origin };
}

async function act(
  page: Page,
  action: Record<string, unknown>
): Promise<APIResponse> {
  const answer = await page.request.post(ACTIONS, {
    headers: await pluginHeaders(page),
    data: { action },
  });
  expect(answer.ok(), `${String(action.kind)}: ${await answer.text()}`).toBe(
    true
  );
  return answer;
}

interface DesignsAnswer {
  meta: {
    template: { id: string } | null;
    alternates: Array<{ id: string; title: string }>;
  };
}

/** Delete the Posts templates: the alternates first, then the default. */
async function clearPostsTemplates(page: Page): Promise<void> {
  const read = await page.request.get(`${DESIGNS}?collection=posts`);
  expect(read.ok(), await read.text()).toBe(true);
  const { meta } = (await read.json()) as DesignsAnswer;
  for (const alternate of meta.alternates) {
    await act(page, { kind: "delete-template", id: alternate.id });
  }
  if (meta.template !== null) {
    await act(page, { kind: "delete-template", id: meta.template.id });
  }
}

/** Poll what a visitor reads at `path` until it draws `heading`. */
async function drawnWith(
  request: APIRequestContext,
  path: string,
  heading: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await request.get(path, { headers: { cookie: "" } });
        return (
          response.status() === 200 && (await response.text()).includes(heading)
        );
      },
      {
        timeout: WRITE_REFRESH_MS,
        intervals: [250, 500, 1_000],
        message: `${path} drawn with "${heading}"`,
      }
    )
    .toBe(true);
}

async function showDocumentPanel(page: Page): Promise<void> {
  const show = page.getByRole("button", { name: "Show document panel" });
  const hide = page.getByRole("button", { name: "Hide document panel" });
  await expect(show.or(hide)).toBeVisible();
  if (await show.isVisible()) await show.click();
  await expect(hide).toBeVisible();
}

/** A template's content and state set as the system's writes leave them. */
async function publishWith(
  api: APIRequestContext,
  id: string,
  heading: string
): Promise<void> {
  const saved = await api.patch(`${TEMPLATES}/${id}`, {
    data: { content: design(heading), status: "published", _overwrite: true },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
}

test.use({ actionTimeout: 30_000 });

test.describe("named alternate templates", () => {
  test("a post picks an alternate, an own design becomes one, and an alternate's delete says how many posts it reaches", async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const api = await signIn(page);
    await clearPostsTemplates(page);
    try {
      const defaultId = await idOf(
        await api.post(TEMPLATES, {
          data: {
            title: DEFAULT_TITLE,
            collection: "posts",
            content: design(DEFAULT_HEADING),
            status: "published",
          },
        }),
        "publishing the Posts default"
      );
      const featuredId = await idOf(
        await act(page, {
          kind: "create-template",
          collection: "posts",
          title: FEATURED_TITLE,
          start: "blank",
        }),
        "making the Posts alternate"
      );
      await publishWith(api, featuredId, FEATURED_HEADING);
      const featuredPost = await idOf(
        await api.post(POSTS, {
          data: { ...FEATURED_POST, status: "published" },
        }),
        "publishing the post that picks"
      );
      await idOf(
        await api.post(POSTS, { data: { ...PLAIN_POST, status: "published" } }),
        "publishing the post left on the default"
      );
      await drawnWith(request, `/blog/${FEATURED_POST.slug}`, DEFAULT_HEADING);

      await test.step("the Design section picks the alternate, listed after the default", async () => {
        await gotoAdmin(page, `/collections/posts/${featuredPost}`);
        await showDocumentPanel(page);
        const section = page.getByRole("region", {
          name: "Design",
          exact: true,
        });
        const picker = section.getByRole("combobox", {
          name: "Collection template",
        });
        await expect(picker).toHaveText(`${DEFAULT_TITLE} (default)`);
        await picker.click();
        const options = page.getByRole("option");
        await expect(options.nth(0)).toHaveText(`${DEFAULT_TITLE} (default)`);
        await expect(options.nth(1)).toHaveText(FEATURED_TITLE);
        await page.getByRole("option", { name: FEATURED_TITLE }).click();
        await expect(picker).toHaveText(FEATURED_TITLE);
        await expect(section).not.toContainText("its own design");

        await drawnWith(
          request,
          `/blog/${FEATURED_POST.slug}`,
          FEATURED_HEADING
        );
        await drawnWith(request, `/blog/${PLAIN_POST.slug}`, DEFAULT_HEADING);
      });

      await test.step("the list's Design column names the template the post picked", async () => {
        await gotoAdmin(page, "/collections/posts");
        await expect(
          page.getByRole("columnheader", { name: "Design", exact: true })
        ).toBeVisible({ timeout: 30_000 });
        await expect(tableRow(page, FEATURED_POST.title)).toContainText(
          FEATURED_TITLE
        );
        await expect(tableRow(page, PLAIN_POST.title)).toContainText(
          "Collection template"
        );
      });

      await test.step("a post's own design kept from before becomes a template the post then uses, drawn as before", async () => {
        const keptPost = await idOf(
          await api.post(POSTS, {
            data: { ...KEPT_POST, status: "published" },
          }),
          "publishing the post with its own design"
        );
        await idOf(
          await api.post(TEMPLATES, {
            data: {
              title: KEPT_POST.title,
              entry: `posts/${keptPost}`,
              entryCollection: "posts",
              entryId: keptPost,
              content: design(OWN_HEADING),
              status: "published",
            },
          }),
          "storing the post's own design as an earlier release made it"
        );
        await drawnWith(request, `/blog/${KEPT_POST.slug}`, OWN_HEADING);

        await gotoAdmin(page, `/collections/posts/${keptPost}`);
        await showDocumentPanel(page);
        const section = page.getByRole("region", {
          name: "Design",
          exact: true,
        });
        await section
          .getByRole("button", { name: "Make it a template" })
          .click();
        const dialog = page.getByRole("alertdialog", {
          name: "Make this design a template?",
        });
        await dialog.getByLabel("Name", { exact: true }).fill(MADE_TITLE);
        const confirm = dialog.getByRole("button", {
          name: "Make it a template",
        });
        await expect(confirm).toBeEnabled({ timeout: 30_000 });
        await confirm.click();
        await expect(dialog).toBeHidden();
        await expect(
          section.getByRole("combobox", { name: "Collection template" })
        ).toHaveText(MADE_TITLE);
        await drawnWith(request, `/blog/${KEPT_POST.slug}`, OWN_HEADING);
      });

      await test.step("deleting the alternate says first how many posts use it, and they are drawn with the default", async () => {
        await gotoAdmin(page, `/collections/templates/${featuredId}`);
        await page.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: /^Delete/ }).click();
        const dialog = page.getByRole("alertdialog", {
          name: `Delete "${FEATURED_TITLE}"?`,
        });
        await expect(dialog).toContainText(
          `Used by 1 post. It is shown with ${DEFAULT_TITLE} (the default) after the delete.`
        );
        const confirm = dialog.getByRole("button", { name: "Delete template" });
        await expect(confirm).toBeEnabled({ timeout: 30_000 });
        await confirm.click();
        await expect
          .poll(async () =>
            (await api.get(`${TEMPLATES}/${featuredId}`)).status()
          )
          .toBe(404);
        await drawnWith(
          request,
          `/blog/${FEATURED_POST.slug}`,
          DEFAULT_HEADING
        );
        // The default is still there, and still the default.
        expect((await api.get(`${TEMPLATES}/${defaultId}`)).ok()).toBe(true);
      });
    } finally {
      await clearPostsTemplates(page);
    }
  });
});
