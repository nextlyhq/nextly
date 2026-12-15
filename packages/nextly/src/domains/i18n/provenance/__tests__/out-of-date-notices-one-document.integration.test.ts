/**
 * A document kept per language but published as one, on every dialect: a collection entry or a
 * Single that is not translatable itself, whose translatable fields the site keeps per language
 * (every installation does). Each of its languages goes live when the document does, so its
 * translators are told when a save publishes it, by a save to every language or in one, nobody
 * is told while it is a draft, and a save that publishes what was live already tells nobody.
 *
 * Items are read back through the notices service's own list, the one the Inbox reads.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { defineCollection, defineSingle, text } from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../../schemas/notices/table-name";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import type { NoticesService } from "../../../notices/notices-service";
import { person } from "../../../workflows/__tests__/helpers/step-harness";

// Kept per language, as every installation keeps translatable fields.
perLanguageStorageSuite();

let current: TestNextly | undefined;

/** The languages each person may not update, set by a case. */
const refusedUpdate = new Map<string, readonly string[]>();

afterEach(async () => {
  refusedUpdate.clear();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (current === undefined) throw new Error("not booted");
  return current;
};

const KIND = "i18n.translation-out-of-date";

const EDITS: ReadonlyArray<[string, string]> = [
  ["read", "posts"],
  ["update", "posts"],
  ["read", "banner"],
  ["update", "banner"],
];

/** Whether `userId` may update in `locale`: refused only a language named for them. */
function mayUpdate(userId: string | undefined, locale: string | undefined) {
  if (userId === undefined || locale === undefined) return true;
  return !(refusedUpdate.get(userId) ?? []).includes(locale);
}

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    localization: {
      locales: [
        { code: "en", label: "English" },
        { code: "ur", label: "Urdu" },
        { code: "fr", label: "French" },
      ],
      defaultLocale: "en",
    },
    collections: [
      // Not translatable itself, so it publishes as one document.
      defineCollection({
        slug: "posts",
        status: true,
        admin: { useAsTitle: "title" },
        access: {
          update: ({ user, locale }) => mayUpdate(user?.id, locale),
        },
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "banner",
        status: true,
        access: {
          update: ({ user, locale }) => mayUpdate(user?.id, locale),
        },
        fields: [text({ name: "tagline" })],
      }),
    ],
  });
  expect(current.adapter.getCapabilities().dialect).toBe(dialect);
  return current;
}

const handler = () => container.get<CollectionsHandler>("collectionsHandler");
const notices = () => container.get<NoticesService>("noticesService");

/** A save of `data` in `locale` by `userId`, as their editor saves it. */
async function save(
  id: string,
  locale: string,
  data: Record<string, unknown>,
  userId: string,
  collectionName = "posts"
): Promise<void> {
  const result = await handler().updateEntry(
    {
      collectionName,
      entryId: id,
      overrideAccess: true,
      locale,
      user: { id: userId },
    },
    { ...data, _overwrite: true }
  );
  if (!result.success) {
    throw new Error(`save refused: ${result.statusCode} ${result.message}`);
  }
}

/** A save of the banner Single in `locale` by `userId`. */
async function saveMasthead(
  locale: string,
  data: Record<string, unknown>,
  userId: string,
  slug = "banner"
): Promise<void> {
  const result = await container
    .get<SingleEntryService>("singleEntryService")
    .update(
      slug,
      { ...data, _overwrite: true },
      { overrideAccess: true, locale, user: { id: userId } }
    );
  if (!result.success) {
    throw new Error(`save refused: ${result.statusCode} ${result.message}`);
  }
}

/** The person's translation items, as their Inbox lists them. */
async function itemsOf(userId: string) {
  return (await notices().find({ userId })).rows.filter(
    row => row.kind === KIND
  );
}

/** The person's one translation item, which must be there. */
async function onlyItemOf(userId: string) {
  const items = await itemsOf(userId);
  expect(items, `${userId}'s translation items`).toHaveLength(1);
  return items[0];
}

/** Every translation item stored, for anyone: who has it, and about what. */
async function stored(): Promise<Array<{ userId: string; subjectId: string }>> {
  const rows = await app().adapter.select<{
    userId: string;
    subjectId: string;
  }>(NOTICES_TABLE, {
    columns: ["userId", "subjectId"],
    where: { and: [{ column: "kind", op: "=", value: KIND }] },
  });
  return rows.sort((a, b) =>
    `${a.userId}${a.subjectId}` < `${b.userId}${b.subjectId}` ? -1 : 1
  );
}

describe.each(getConfiguredTestDialects())(
  "a document published as one tells its translators when it goes live (%s)",
  dialect => {
    /** A post written in English, a draft. */
    async function post(): Promise<string> {
      const created = (await app().nextly.create({
        collection: "posts",
        locale: "en",
        data: { title: "Hello", body: "Welcome.", status: "draft" },
      })) as unknown as { item: { id: string } };
      return created.item.id;
    }

    it("tells nobody while a post is a draft, and its translators once a save publishes it", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await post();
      await save(id, "ur", { title: "Salam" }, "tara", "posts");
      await save(id, "en", { title: "Hello there" }, "pat", "posts");
      expect(await stored()).toEqual([]);

      // A save in English alone that names the status: the whole post goes live.
      await save(id, "en", { status: "published" }, "pat", "posts");

      expect(await stored()).toEqual([
        expect.objectContaining({
          userId: "tara",
          subjectId: `ur:collection:posts:${id}`,
        }),
      ]);
    });

    it("tells nobody when a published post is saved published again, putting nothing new live", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      await person(app(), "pat", EDITS);
      const id = await post();
      await save(id, "ur", { title: "Salam" }, "tara", "posts");
      await save(id, "fr", { title: "Bonjour" }, "finn", "posts");
      await save(id, "en", { title: "Hello there" }, "pat", "posts");
      // Finn may not update the French when it is published, so Finn is not told then.
      refusedUpdate.set("finn", ["fr"]);
      await save(id, "en", { status: "published" }, "pat", "posts");
      refusedUpdate.clear();

      await save(id, "en", { status: "published" }, "pat", "posts");

      // Nothing went live that was not live already: Finn, who may update it again, hears
      // nothing.
      expect(await itemsOf("finn")).toEqual([]);
      expect(await itemsOf("tara")).toHaveLength(1);
    });

    it("tells nobody while the banner is a draft, and its translators once it is published, by a save to every language or one", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      await saveMasthead("en", { tagline: "Hello" }, "pat", "banner");
      await saveMasthead("ur", { tagline: "Salam" }, "tara", "banner");
      await saveMasthead("en", { tagline: "Hello there" }, "pat", "banner");
      expect(await stored()).toEqual([]);

      await saveMasthead("*", { status: "published" }, "pat", "banner");

      expect((await onlyItemOf("tara")).title).toBe(
        "“Banner” needs Urdu updated after the English change"
      );
    });

    it("tells the banner's translators once a save in one language publishes it", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      await saveMasthead("en", { tagline: "Hello" }, "pat", "banner");
      await saveMasthead("ur", { tagline: "Salam" }, "tara", "banner");
      await saveMasthead("en", { tagline: "Hello there" }, "pat", "banner");

      await saveMasthead("en", { status: "published" }, "pat", "banner");

      expect(await itemsOf("tara")).toHaveLength(1);
    });

    it("tells nobody when the published banner is saved published again", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      await person(app(), "pat", EDITS);
      await saveMasthead("en", { tagline: "Hello" }, "pat", "banner");
      await saveMasthead("ur", { tagline: "Salam" }, "tara", "banner");
      await saveMasthead("fr", { tagline: "Bonjour" }, "finn", "banner");
      await saveMasthead("en", { tagline: "Hello there" }, "pat", "banner");
      refusedUpdate.set("finn", ["fr"]);
      await saveMasthead("*", { status: "published" }, "pat", "banner");
      refusedUpdate.clear();

      await saveMasthead("*", { status: "published" }, "pat", "banner");

      expect(await itemsOf("finn")).toEqual([]);
      expect(await itemsOf("tara")).toHaveLength(1);
    });
  }
);
