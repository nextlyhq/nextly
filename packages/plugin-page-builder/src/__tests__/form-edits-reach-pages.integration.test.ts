/**
 * A cached page that places a provider's form is refreshed by a write to that
 * form, through the real path, with no save of the page itself.
 *
 * The page is drawn by the route the page-builder docs show for the site,
 * every cached read of its render going through nextly's `cachedFind` into
 * the cached-read function an app registers under Cache Components. The one
 * registered here records the key and tags each read is handed, then reads.
 * Under Next.js a read nested in a page's render puts its tags on that page's
 * cache entry, so the tags recorded during the render are what the page is
 * cached under (`cached-site-pages.integration.test.ts` holds the same
 * harness for the page's other sources).
 *
 * The provider keeps its forms in a collection of its own, as the forms
 * plugin does, and names the tag a write to a form's row expires. Writes go
 * through the real Direct API, and the expiry is the production adapter's:
 * `NextCacheRevalidator` over a `next/cache` that records each tag expired.
 *
 * @module __tests__/form-edits-reach-pages.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicContentPage } from "@nextlyhq/blocks-react/next";
import { definePlugin, entryIdTag } from "@nextlyhq/plugin-sdk";
import type {
  FormProvider,
  FormProviderService,
} from "@nextlyhq/plugin-sdk/blocks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { container } from "nextly";
import { defineCollection, text } from "nextly/config";
import {
  NextCacheRevalidator,
  registerCachedRead,
  runRegisteredRead,
  type NextCacheModule,
} from "nextly/runtime";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FORM_SERVICE } from "../forms/providers";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilderContent } from "../page-content";
import { pageBuilder } from "../plugin";

const SLUG = "form-page";
const FORMS = "acme-forms";

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

/** The instance the provider reads its forms from, once booted. */
let reading: TestNextly | undefined;

/**
 * A provider keeping its forms as rows of {@link FORMS}: a form's one field
 * is a dropdown labelled by the row's `label`, its options the row's
 * comma-separated `options`. It names the tag a write to a form's row
 * expires, so a page drawing the form can be cached under it.
 */
const acme: FormProvider = {
  id: "acme",
  label: "Acme forms",
  list: async () => [],
  describe: async ref => {
    const row = (await reading?.nextly
      .findByID({ collection: FORMS, id: ref, overrideAccess: true })
      .catch(() => null)) as
      | { label?: unknown; options?: unknown }
      | null
      | undefined;
    if (row === null || row === undefined) return { unavailable: "missing" };
    return {
      ref,
      title: ref,
      fields: [
        {
          name: "where",
          label: String(row.label),
          kind: "select",
          options: String(row.options)
            .split(",")
            .map(value => ({ value, label: value })),
        },
      ],
      submitText: "Send",
      afterSending: { kind: "message", message: "Thanks." },
      encoding: "urlencoded",
    };
  },
  cacheTags: ref => [entryIdTag(FORMS, ref)],
  accept: async () => ({ kind: "sent" }),
};

const acmePlugin = definePlugin({
  name: "@test/acme-forms",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init: ctx => {
    const service = ctx.services.plugins[PAGE_BUILDER_PLUGIN_NAME]?.[
      FORM_SERVICE
    ] as FormProviderService;
    service.register(acme);
  },
} as never);

/** Every read's key and tags, while the page is being rendered. */
let recording: { keys: string[]; tags: Set<string> } | undefined;
/** Every tag the production revalidator asked `next/cache` to expire. */
const expired: string[] = [];
const nextCache: NextCacheModule = {
  revalidateTag: tag => {
    expired.push(tag);
  },
  revalidatePath: () => {},
};

describe.each(getConfiguredTestDialects())(
  "a page placing a form is refreshed by a write to the form (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let formId = "";
    /** The tags the page is cached under, from its last render. */
    let pageTags = new Set<string>();
    /** The keys of the reads its last render made. */
    let pageKeys: string[] = [];

    async function render(): Promise<string> {
      const route = createPublicContentPage({
        ...pageBuilderContent({ nextly: t.nextly as never }),
        pages: {
          collections: ["pages"],
          field: "content",
          nextly: t.nextly as never,
          blocks: createBlockResolver(coreBlocks),
        },
      });
      recording = { keys: [], tags: new Set() };
      try {
        const element = (await route.ContentPage({
          params: { slug: [SLUG] },
        })) as ReactElement;
        // The Form block reads its form while it is drawn, so the page is
        // drawn whole, every suspended block settled, before the reads it
        // made are taken as what it is cached under.
        const stream = await renderToReadableStream(element);
        await stream.allReady;
        const html = await new Response(stream).text();
        pageTags = recording.tags;
        pageKeys = recording.keys;
        return html;
      } finally {
        recording = undefined;
      }
    }

    /** Runs `write`, and answers whether it expired a tag the page carries. */
    async function reaches(write: () => Promise<unknown>): Promise<boolean> {
      expired.length = 0;
      await write();
      // The write did expire something: "the page was not hit" against a
      // write that expired nothing would pass for the wrong reason.
      expect(expired.length).toBeGreaterThan(0);
      return expired.some(tag => pageTags.has(tag));
    }

    beforeAll(async () => {
      container.registerSingleton(
        "cacheRevalidator",
        () => new NextCacheRevalidator(() => nextCache)
      );
      registerCachedRead(async (key, tags) => {
        const value = await runRegisteredRead(key);
        recording?.keys.push(key);
        for (const tag of tags) recording?.tags.add(tag);
        return value;
      }, true);
      t = await createTestNextly({
        dialect,
        plugins: [pageBuilder(), acmePlugin],
        collections: [
          defineCollection({
            slug: FORMS,
            fields: [
              text({ name: "title" }),
              text({ name: "label" }),
              text({ name: "options" }),
            ],
          }),
        ],
        seedPublic: true,
      });
      reading = t;
      formId = idOf(
        await t.nextly.create({
          collection: FORMS,
          data: {
            title: "Visit",
            label: "Select a location",
            options: "North,South",
          },
          overrideAccess: true,
        })
      );
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Form page",
          slug: SLUG,
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "picked",
                type: "core/form",
                version: 2,
                props: { form: { provider: "acme", ref: formId } },
              },
            ],
          },
          status: "published",
        },
        overrideAccess: true,
      });
      // The positive control: the form is drawn from its row, and its
      // description is one of the reads the page's render made.
      const first = await render();
      expect(first).toContain("Select a location");
      expect(first).toContain(">South</option>");
      expect(first).not.toContain(">West</option>");
      expect(
        pageKeys.some(key => key.includes("nextly-form-description"))
      ).toBe(true);
    });

    afterAll(async () => {
      registerCachedRead(async () => undefined, false);
      reading = undefined;
      await t?.destroy();
    });

    it("an edit of the form's options and label reaches the page, and shows", async () => {
      await render();
      expect(
        await reaches(() =>
          t.nextly.update({
            collection: FORMS,
            id: formId,
            data: {
              label: "Choose a branch",
              options: "North,South,West",
              _overwrite: true,
            },
            overrideAccess: true,
          })
        )
      ).toBe(true);
      const html = await render();
      expect(html).toContain("Choose a branch");
      expect(html).toContain(">West</option>");
    });

    it("an edit of another form leaves the page cached", async () => {
      const otherId = idOf(
        await t.nextly.create({
          collection: FORMS,
          data: { title: "Other", label: "Other label", options: "One" },
          overrideAccess: true,
        })
      );
      await render();
      // Only the form the page draws: a write to any other form of the
      // provider's refreshes none of the pages that do not draw it.
      expect(
        await reaches(() =>
          t.nextly.update({
            collection: FORMS,
            id: otherId,
            data: { label: "Other label two", _overwrite: true },
            overrideAccess: true,
          })
        )
      ).toBe(false);
    });

    it("a delete of the form reaches the page, which then draws without it", async () => {
      await render();
      expect(
        await reaches(() =>
          t.nextly.delete({
            collection: FORMS,
            id: formId,
            overrideAccess: true,
          })
        )
      ).toBe(true);
      const html = await render();
      expect(html).not.toContain("Choose a branch");
      expect(html).not.toContain("<form");
    });
  }
);
