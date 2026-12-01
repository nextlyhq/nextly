/**
 * An Entry content block in the template of a collection with no Page
 * Builder field: its note says how to show the collection's rich-text body,
 * and its button puts a Rich text block, connected to that field, in its
 * place. The canvas then draws the previewed entry's own rich text, and the
 * template saves the block with its connection.
 *
 * The collection is made through the two calls the Schema Builder makes, and
 * its template through the REST API the editor writes with, so this runs on
 * the dev server (`DEV_SPECS` in `playwright.config.ts`): a production build
 * turns the Schema Builder off and refuses its calls.
 *
 * @module tests/builder-entry-content-rich-text
 */
import { expect, type APIRequestContext } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { canvasFrame } from "./support/canvas-frame";
import { LOCK } from "./support/locks";
import {
  createEntry,
  createRuntimeCollection,
  expectOk,
  removeMigrationsOf,
  removeRuntimeCollection,
} from "./support/runtime-collection";
import { storedPageNodes } from "./support/stored-page";
import { test } from "./support/test";

// Makes a collection at runtime, as the Schema Builder specs do.
test.describe.configure({ lock: [LOCK.schema] });

const RUN = Date.now().toString(36);

const TEMPLATES = "/admin/api/collections/templates/entries";

/** A rich-text value of one paragraph. */
const richText = (words: string) => ({
  root: {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", text: words }] },
    ],
  },
});

/** A draft template for `collection` holding one Entry content block. */
async function draftTemplate(
  api: APIRequestContext,
  collection: string
): Promise<string> {
  const created = await api.post(TEMPLATES, {
    data: {
      title: `Notes template ${RUN}`,
      collection,
      content: {
        formatVersion: 1,
        kind: "template",
        nodes: [
          {
            id: "entry-body",
            type: "core/entry-content",
            version: 1,
            props: {},
          },
        ],
      },
      status: "draft",
    },
  });
  await expectOk(created, "creating the template");
  return String(((await created.json()) as { item: { id: string } }).item.id);
}

test("puts a Rich text block connected to the collection's rich-text field in Entry content's place", async ({
  page,
}) => {
  // The dev server compiles the builder on first use.
  test.setTimeout(120_000);
  // A collection name is lowercase letters, digits and underscores.
  const slug = `notes_${RUN}`;
  const words = `Note body ${RUN}`;
  const api = page.request;
  let template: string | undefined;
  try {
    await createRuntimeCollection(api, slug, [
      { name: "content", type: "richText", label: "Content" },
    ]);
    await createEntry(api, slug, {
      title: `First note ${RUN}`,
      content: richText(words),
    });
    template = await draftTemplate(api, slug);

    await gotoAdmin(
      page,
      `/collections/templates/${template}/builder?field=content`
    );
    const canvas = canvasFrame(page);
    // The note, naming the collection and its rich-text field.
    const note = canvas.getByText(
      "Runtime pages have no Page Builder field. To show a rich-text body, add a Rich text block and connect it to Content."
    );
    await expect(note).toBeVisible({ timeout: 60_000 });
    // The control: the entry's words are not drawn while Entry content
    // stands, since it has no Page Builder field to draw.
    await expect(canvas.getByText(words)).toHaveCount(0);

    await canvas
      .getByRole("button", {
        name: "Replace with Rich text connected to Content",
      })
      .click();

    // The Rich text block draws the previewed entry's own rich text, in
    // Entry content's place, and the note is gone.
    await expect(canvas.getByText(words)).toBeVisible();
    await expect(note).toHaveCount(0);
    // The new block is selected: its toolbar shows, and the panel no longer
    // shows the template's own settings.
    await expect(
      page.getByRole("toolbar", { name: "Block actions" })
    ).toBeVisible();
    await expect(page.getByText("Collection template settings")).toHaveCount(0);

    // One undo brings Entry content and its note back; pressed again, the
    // Rich text block returns.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(note).toBeVisible();
    await expect(canvas.getByText(words)).toHaveCount(0);
    await canvas
      .getByRole("button", {
        name: "Replace with Rich text connected to Content",
      })
      .click();
    await expect(canvas.getByText(words)).toBeVisible();

    // Saved, the template holds the Rich text block with its connection, in
    // the place and under the id Entry content had.
    await page
      .getByRole("button", { name: /^(Save|Save draft|Publish)$/ })
      .first()
      .click();
    await expect
      .poll(async () => storedPageNodes(api, TEMPLATES, template ?? ""), {
        timeout: 15_000,
      })
      .toEqual([
        expect.objectContaining({
          id: "entry-body",
          type: "core/rich-text",
          bindings: { content: { $bind: "content" } },
        }),
      ]);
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
      const removed = await api.delete(`${TEMPLATES}/${template}`);
      if (removed.status() !== 404) {
        await expectOk(removed, "removing the template");
      }
    });
    await attempt(() => removeRuntimeCollection(api, slug));
    await attempt(() => removeMigrationsOf(slug));
    if (failures.length > 0) throw failures[0];
  }
});
