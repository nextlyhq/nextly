/**
 * A change tells its translators exactly when readers are served it, on every dialect, as the read
 * path itself decides: the default language with no status of its own follows its document, a
 * draft a due release reveals is served, and a published document a due release withdraws is not.
 * Where that question cannot be answered, the change still commits as written, nobody is told,
 * and the failure is logged.
 *
 * Items are read back through the notices service's own list, the one the Inbox reads.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { grantTo } from "../../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { defineCollection, text } from "../../../../config";
import { container } from "../../../../di/container";
import { getNextlyLogger } from "../../../../observability/logger";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { CollectionRegistryService } from "../../../collections/services/collection-registry-service";
import type { NoticesService } from "../../../notices/notices-service";
import { seedPlainAuthor } from "../../../releases/__tests__/helpers/live-author";
import { scheduleAsItStands } from "../../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../../releases/releases-repository";
import { person } from "../../../workflows/__tests__/helpers/step-harness";
import { settledForTests } from "../out-of-date-notices";

// Kept per language, as every installation keeps translatable fields.
perLanguageStorageSuite();

/** Set by a case: whether asking if a language is served fails. */
const liveness = vi.hoisted(() => ({ fails: false }));

vi.mock("../../../versions/part-liveness", async original => {
  const real =
    await original<typeof import("../../../versions/part-liveness")>();
  return {
    ...real,
    readPartIsLive: (...args: Parameters<typeof real.readPartIsLive>) => {
      if (liveness.fails) {
        return Promise.reject(new Error("liveness could not be read"));
      }
      return real.readPartIsLive(...args);
    },
  };
});

let current: TestNextly | undefined;

afterEach(async () => {
  liveness.fails = false;
  vi.restoreAllMocks();
  await settledForTests();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (current === undefined) throw new Error("not booted");
  return current;
};

const KIND = "i18n.translation-out-of-date";

const EDITS: ReadonlyArray<[string, string]> = [
  ["read", "articles"],
  ["update", "articles"],
  ["read", "posts"],
  ["update", "posts"],
];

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
      // Each language with its own draft or published state.
      defineCollection({
        slug: "articles",
        localized: true,
        status: true,
        admin: { useAsTitle: "title" },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "body", localized: true }),
        ],
      }),
      // Published as one document, so a release puts every language live or takes it down.
      defineCollection({
        slug: "posts",
        status: true,
        admin: { useAsTitle: "title" },
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [text({ name: "title" }), text({ name: "body" })],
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
  collectionName: string,
  id: string,
  locale: string,
  data: Record<string, unknown>,
  userId: string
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

/** A document of `collection` written in English, in `status`. */
async function written(
  collection: string,
  status: "draft" | "published"
): Promise<string> {
  const created = (await app().nextly.create({
    collection,
    locale: "en",
    data: { title: "About us", body: "We make things.", status },
  })) as unknown as { item: { id: string } };
  return created.item.id;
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

/**
 * A due release holding the post, to publish or to take it down: added as the product adds one,
 * ready, and scheduled for an instant already past, so readers are served what it decides before
 * its run writes anything.
 */
async function dueRelease(
  entryId: string,
  action: "publish" | "unpublish"
): Promise<void> {
  const t = app();
  const author = await seedPlainAuthor(t);
  await grantTo(t, author, "update", ["posts"]);
  await grantTo(t, author, action, ["posts"]);
  const release = await t.nextly.releases.create({ title: "Go live" });
  await t.nextly.releases.addMember({
    releaseId: release.id,
    scopeKind: "collection",
    scopeSlug: "posts",
    entryId,
    locale: null,
    action,
    userId: author,
  });
  expect(
    (await t.nextly.releases.readiness({ releaseId: release.id })).hard
  ).toEqual([]);
  expect(
    await scheduleAsItStands(
      new ReleasesRepository(t.adapter),
      release.id,
      new Date("2020-01-01T00:00:00Z"),
      "UTC"
    )
  ).toBe(true);
}

/** The English translation row's own status, as stored. */
async function englishStatusOf(id: string): Promise<unknown> {
  const rows = await app().adapter.select<{ _status: unknown }>(
    await translationsOf("articles"),
    {
      columns: ["_status"],
      where: {
        and: [
          { column: "_parent", op: "=", value: id },
          { column: "_locale", op: "=", value: "en" },
        ],
      },
    }
  );
  expect(rows).toHaveLength(1);
  return rows[0]._status;
}

/** The table of `slug`'s documents. */
async function tableOf(slug: string): Promise<string> {
  const record = await container
    .get<CollectionRegistryService>("collectionRegistryService")
    .getCollectionBySlug(slug);
  if (record === null) throw new Error(`no ${slug} collection`);
  return record.tableName;
}

/** The per-language table of `slug`'s translatable values. */
async function translationsOf(slug: string): Promise<string> {
  return `${await tableOf(slug)}_locales`;
}

/**
 * The post's main row status as stored: what a due release decides over, unwritten until its run,
 * so a case reads the release's decision and not a status already written.
 */
async function storedStatusOf(id: string): Promise<unknown> {
  const rows = await app().adapter.select<{ status: unknown }>(
    await tableOf("posts"),
    {
      columns: ["status"],
      where: { and: [{ column: "id", op: "=", value: id }] },
    }
  );
  expect(rows).toHaveLength(1);
  return rows[0].status;
}

describe.each(getConfiguredTestDialects())(
  "a change tells its translators when readers are served it (%s)",
  dialect => {
    it("tells of the default language where it keeps no status of its own and its document is published", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("articles", "published");
      await save("articles", id, "ur", { body: "Hum" }, "tara");
      // An English row kept with no status of its own, as one written before it kept any.
      await app().adapter.update(
        await translationsOf("articles"),
        { _status: null },
        {
          and: [
            { column: "_parent", op: "=", value: id },
            { column: "_locale", op: "=", value: "en" },
          ],
        }
      );

      await save(
        "articles",
        id,
        "en",
        { body: "We make better things." },
        "pat"
      );

      // Still none of its own: the English readers are served is its document's.
      expect(await englishStatusOf(id)).toBeNull();
      expect((await onlyItemOf("tara")).readAt).toBeNull();
    });

    it("tells of a draft once a due release reveals it to readers", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("posts", "draft");
      await save("posts", id, "ur", { body: "Hum" }, "tara");
      await save("posts", id, "en", { body: "We make better things." }, "pat");
      // A draft nothing reveals is served to nobody.
      expect(await itemsOf("tara")).toEqual([]);

      await dueRelease(id, "publish");
      await save(
        "posts",
        id,
        "en",
        { body: "We make the best things." },
        "pat"
      );

      expect(await storedStatusOf(id)).toBe("draft");
      expect((await onlyItemOf("tara")).readAt).toBeNull();
    });

    it("tells nobody of a published document a due release withdraws from readers", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("posts", "published");
      await save("posts", id, "ur", { body: "Hum" }, "tara");
      await save("posts", id, "en", { body: "We make better things." }, "pat");
      const told = await onlyItemOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });

      await dueRelease(id, "unpublish");
      await save(
        "posts",
        id,
        "en",
        { body: "We make the best things." },
        "pat"
      );

      // Read as she left it: the change is one no reader is served.
      expect(await storedStatusOf(id)).toBe("published");
      expect((await onlyItemOf("tara")).readAt).not.toBeNull();
    });

    it("commits the change and tells nobody where whether it is served cannot be read", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("posts", "published");
      await save("posts", id, "ur", { body: "Hum" }, "tara");
      const logged = vi.spyOn(getNextlyLogger(), "error");
      liveness.fails = true;

      await save("posts", id, "en", { body: "We make better things." }, "pat");

      const read = (await app().nextly.findByID({
        collection: "posts",
        id,
        locale: "en",
        overrideAccess: true,
      })) as unknown as { body?: unknown; status?: unknown };
      expect(read).toMatchObject({
        body: "We make better things.",
        status: "published",
      });
      expect(await itemsOf("tara")).toEqual([]);
      expect(logged).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "translation-notice-failed",
          stage: "tell",
          message: "liveness could not be read",
        })
      );
    });
  }
);
