/**
 * Telling translators never undoes the change it reports, on every dialect: with the step that
 * queues the telling failing inside the publish's transaction, a collection entry's publish and a
 * Single's still commit, and read back published as written.
 *
 * The queueing step is the one door every path settles through (`settleAfterCommit`): replaced
 * here by one that fails, as a module that cannot load, an adapter that cannot be found or a
 * registration that throws would.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineSingle, text } from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";

const failures = vi.hoisted(() => ({ asked: 0 }));

vi.mock("../out-of-date-notices", async original => ({
  ...(await original<typeof import("../out-of-date-notices")>()),
  settleTranslationNoticesAfterCommit: async () => {
    failures.asked += 1;
    throw new Error("the translation notices could not be queued");
  },
}));

let current: TestNextly | undefined;

afterEach(async () => {
  failures.asked = 0;
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    localization: {
      locales: [
        { code: "en", label: "English" },
        { code: "ur", label: "Urdu" },
      ],
      defaultLocale: "en",
    },
    collections: [
      defineCollection({
        slug: "articles",
        localized: true,
        status: true,
        fields: [text({ name: "title", localized: true })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "notice",
        localized: true,
        status: true,
        fields: [text({ name: "tagline", localized: true })],
      }),
    ],
  });
  expect(current.adapter.getCapabilities().dialect).toBe(dialect);
  return current;
}

describe.each(getConfiguredTestDialects())(
  "telling translators never undoes the change it reports (%s)",
  dialect => {
    it("publishes a collection entry though the telling fails", async () => {
      const t = await boot(dialect);
      const handler = container.get<CollectionsHandler>("collectionsHandler");
      const created = (await t.nextly.create({
        collection: "articles",
        locale: "en",
        data: { title: "About us", status: "draft" },
      })) as unknown as { item: { id: string } };
      const id = created.item.id;
      // Settled during setup too (the create writes live-stored values): only the publish's own
      // settling counts.
      const before = failures.asked;

      const published = await handler.updateEntry(
        {
          collectionName: "articles",
          entryId: id,
          overrideAccess: true,
          locale: "en",
          user: { id: "pat" },
        },
        { title: "About us, published", status: "published", _overwrite: true }
      );

      expect(published.success).toBe(true);
      expect(failures.asked).toBeGreaterThan(before);
      const read = await handler.getEntry({
        collectionName: "articles",
        entryId: id,
        locale: "en",
        overrideAccess: true,
        fallbackLocale: false,
      });
      expect(read.data).toMatchObject({
        title: "About us, published",
        status: "published",
      });
    });

    it("publishes every language of a Single though the telling fails", async () => {
      await boot(dialect);
      const singles = container.get<SingleEntryService>("singleEntryService");
      const saved = await singles.update(
        "notice",
        { tagline: "Hello", _overwrite: true },
        { overrideAccess: true, locale: "en", user: { id: "pat" } }
      );
      expect(saved.success).toBe(true);
      const before = failures.asked;

      const published = await singles.publishAllLocales("notice", {
        overrideAccess: true,
        user: { id: "pat" },
        data: { _overwrite: true },
      });

      expect(published.success).toBe(true);
      expect(failures.asked).toBeGreaterThan(before);
      const read = await singles.get("notice", {
        overrideAccess: true,
        locale: "en",
      });
      expect(read.data).toMatchObject({
        tagline: "Hello",
        status: "published",
      });
    });
  }
);
