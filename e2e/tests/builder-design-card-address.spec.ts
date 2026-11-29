/**
 * The entry's Design card is honest about a collection with no address: a
 * Schema Builder collection whose template is published but has no Address
 * shows no entry as a page, and the card says so rather than "every entry
 * uses it", with "Set the address" to an author who may manage template
 * routing. Setting the address in the template's form and publishing brings
 * the card's usual words back, and the entry is served at the address.
 *
 * The collection is made through the two calls the Schema Builder makes, and
 * its template through the REST API the editor writes with, so this runs on
 * the dev server (`DEV_SPECS` in `playwright.config.ts`): a production build
 * turns the Schema Builder off and refuses its calls.
 *
 * @module tests/builder-design-card-address
 */
import { expect, type APIRequestContext } from "@playwright/test";

import { test } from "./support/test";
import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import {
  createEntry,
  createRuntimeCollection,
  expectOk,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";

// Makes a collection at runtime, as the Schema Builder specs do.
test.describe.configure({ lock: [LOCK.schema] });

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

test("says a collection with no address shows no entry as a page, until its address is set", async ({
  page,
}) => {
  // A collection name is lowercase letters, digits and underscores.
  const slug = `stories_${RUN}`;
  const address = `/stories-${RUN}`;
  const api = page.request;
  let template: string | undefined;
  try {
    await createRuntimeCollection(api, slug, [
      { name: "summary", type: "text", label: "Summary" },
    ]);
    const story = { title: `First story ${RUN}`, slug: `first-${RUN}` };
    const entry = await createEntry(api, slug, story);
    template = await publishedTemplate(api, slug);

    // The card, with the template published and no address anywhere.
    await gotoAdmin(page, `/collections/${slug}/${entry}`);
    const card = page.getByRole("region", { name: "Design" });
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
    await page
      .getByRole("button", { name: /^Publish/ })
      .first()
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

    // Back on the entry, the card's usual words; the entry is served there.
    await gotoAdmin(page, `/collections/${slug}/${entry}`);
    await expect(
      card.getByText(
        "Every runtime page uses it. Edit the template to change all runtime pages."
      )
    ).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Set the address" })
    ).toHaveCount(0);
    const served = await api.get(`${address}/${story.slug}`);
    expect(served.status(), `${address}/${story.slug}`).toBe(200);
    expect(await served.text()).toContain(story.title);
  } finally {
    // The template first, which names the collection, then the collection,
    // so a rerun on the same database starts clean. Each step runs whatever
    // the one before did, and the first failure is reported at the end.
    const failures: unknown[] = [];
    const attempt = async (step: () => Promise<void>): Promise<void> => {
      await step().catch((error: unknown) => {
        failures.push(error);
      });
    };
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
