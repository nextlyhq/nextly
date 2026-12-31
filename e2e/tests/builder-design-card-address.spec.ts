/**
 * The entry's Design card is honest about a collection with no address: a
 * Schema Builder collection whose template is published but has no Address
 * shows no entry as a page, and the card says so rather than "every entry
 * uses it", with "Set the address" to an author who may manage template
 * routing. Setting the address in the template's form and publishing it,
 * answering the question a template's publish asks, leaves the card its
 * "Shown with" line and a link to the entry's page, and the entry is served
 * at the address.
 *
 * The collection is made through the two calls the Schema Builder makes, and
 * its template through the REST API the editor writes with, so this runs on
 * the dev server (`DEV_SPECS` in `playwright.config.ts`): a production build
 * turns the Schema Builder off and refuses its calls.
 *
 * @module tests/builder-design-card-address
 */
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { documentBar, saveFromBar } from "./support/document-bar";
import { LOCK } from "./support/locks";
import {
  createEntry,
  createRuntimeCollection,
  expectOk,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { letVisitorsRead } from "./support/visitor-read";

// Makes a collection at runtime, as the Schema Builder specs do, and lets
// visitors read it, which changes the Public role.
test.describe.configure({ lock: [LOCK.schema, LOCK.usersRoles] });

const RUN = Date.now().toString(36);

/** The template: the entry's title as its heading. */
const TEMPLATE = {
  formatVersion: 1,
  kind: "template",
  nodes: [
    {
      id: "entry-title",
      type: "core/heading",
      version: 1,
      props: { text: "Untitled", level: "h1" },
      bindings: { text: { $bind: "title", fallback: "Untitled" } },
    },
  ],
};

/** A published template for `collection` with no address, answering its id. */
async function publishedTemplate(
  api: APIRequestContext,
  collection: string
): Promise<string> {
  const created = await api.post("/admin/api/collections/templates/entries", {
    data: {
      title: `Story template ${RUN}`,
      collection,
      content: TEMPLATE,
      status: "published",
    },
  });
  await expectOk(created, "publishing the template");
  return String(((await created.json()) as { item: { id: string } }).item.id);
}

/**
 * The entry's Design card, in its document panel. Under the width the panel
 * docks at it floats over the fields, shown when asked for, so it is opened
 * where it is not already showing.
 */
async function designCard(page: Page): Promise<Locator> {
  const panel = page.getByRole("complementary", { name: "Document panel" });
  const show = page.getByRole("button", { name: "Show document panel" });
  await expect(show.or(panel)).toBeVisible({ timeout: 30_000 });
  if (await show.isVisible()) await show.click();
  await expect(panel).toBeVisible();
  return panel.getByRole("region", { name: "Design", exact: true });
}

test("says a collection with no address shows no entry as a page, until its address is set", async ({
  page,
  request,
}) => {
  // The dev server compiles the entry screen and the template form on first
  // use.
  test.setTimeout(120_000);
  // A collection name is lowercase letters, digits and underscores.
  const slug = `stories_${RUN}`;
  const address = `/stories-${RUN}`;
  const api = page.request;
  let template: string | undefined;
  let takeBackRead: (() => Promise<void>) | undefined;
  try {
    await createRuntimeCollection(api, slug, [
      { name: "summary", type: "text", label: "Summary" },
    ]);
    const story = { title: `First story ${RUN}`, slug: `first-${RUN}` };
    const entry = await createEntry(api, slug, story);
    template = await publishedTemplate(api, slug);
    takeBackRead = await letVisitorsRead(api, slug);

    // The card, with the template published and no address anywhere.
    await gotoAdmin(page, `/collections/${slug}/${entry}`);
    const card = await designCard(page);
    await expect(
      card.getByText(
        "The design is ready, but no runtime pages are shown as pages yet: they have no address."
      )
    ).toBeVisible();
    await expect(card.getByText(/uses it\./)).toHaveCount(0);

    // "Set the address" opens the template's own form, at its Address.
    await card.getByRole("button", { name: "Set the address" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/collections/templates/${template}$`)
    );
    const input = page.getByRole("textbox", { name: "Address", exact: true });
    await expect(input).toBeEditable();
    await input.fill(address);
    // A live template saves the change as its working draft first, and then
    // leads with "Publish changes", which asks what the publish does first.
    await saveFromBar(page);
    await documentBar(page)
      .getByRole("button", { name: "Publish changes", exact: true })
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Publish", exact: true })
      .click();
    await expect
      .poll(async () => {
        const read = await api.get(
          `/admin/api/collections/templates/entries/${template}`
        );
        // A read by id answers the entry itself, without an envelope.
        const body = (await read.json()) as {
          address?: unknown;
          status?: unknown;
        };
        return [body.address, body.status];
      })
      .toEqual([address, "published"]);

    // Back on the entry, the card's "Shown with" line, with a link to the
    // entry's page at the address; the entry is served there.
    await gotoAdmin(page, `/collections/${slug}/${entry}`);
    const after = await designCard(page);
    await expect(
      after.getByRole("link", { name: "View page" })
    ).toHaveAttribute("href", `${address}/${story.slug}`);
    await expect(
      after.getByText(
        "The design is ready, but no runtime pages are shown as pages yet: they have no address."
      )
    ).toHaveCount(0);
    await expect(
      after.getByRole("button", { name: "Set the address" })
    ).toHaveCount(0);
    // As a visitor, with no session.
    const served = await request.get(`${address}/${story.slug}`, {
      headers: { cookie: "" },
    });
    expect(served.status(), `${address}/${story.slug}`).toBe(200);
    expect(await served.text()).toContain(story.title);
  } finally {
    // The template first, which names the collection, then the collection,
    // so a rerun on the same database starts clean. Each step runs whatever
    // the one before did, and the first failure is reported at the end.
    // The Public role's grant is taken back first, whatever failed.
    const failures: unknown[] = [];
    const attempt = async (step: () => Promise<void>): Promise<void> => {
      await step().catch((error: unknown) => {
        failures.push(error);
      });
    };
    await attempt(async () => {
      await takeBackRead?.();
    });
    await attempt(async () => {
      if (template === undefined) return;
      const removed = await api.delete(
        `/admin/api/collections/templates/entries/${template}`
      );
      if (removed.status() !== 404) {
        await expectOk(removed, "removing the template");
      }
    });
    await attempt(() => removeRuntimeCollection(api, slug));
    await attempt(() => removeMigrationsOf(slug));
    if (failures.length > 0) throw failures[0];
  }
});
