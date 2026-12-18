/**
 * A change tells its translators exactly when readers are served it, on every dialect, as the read
 * path itself decides, for a collection's document and a Single alike: a draft a due release
 * reveals is served, and neither a published document a due release withdraws nor a language the
 * site has removed is. A release that comes due tells
 * nobody by itself: its translators hear of a change at the next save that changes or publishes
 * that change's language, or once the release's run publishes it.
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
import { defineCollection, defineSingle, text } from "../../../../config";
import { container } from "../../../../di/container";
import { getNextlyLogger } from "../../../../observability/logger";
import { systemRunTargetFor } from "../../../audit/system-run";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import type { CollectionRegistryService } from "../../../collections/services/collection-registry-service";
import type { LanguageRegistry } from "../../language-registry";
import type { SingleRegistryService } from "../../../singles/services/single-registry-service";
import type { NoticesService } from "../../../notices/notices-service";
import { seedPlainAuthor } from "../../../releases/__tests__/helpers/live-author";
import {
  lockServerOf,
  scheduleAsItStands,
} from "../../../releases/__tests__/helpers/release-writes";
import { applyDueReleases } from "../../../releases/apply-due-releases";
import { createReleaseMutations } from "../../../releases/release-mutations";
import { ReleasesRepository } from "../../../releases/releases-repository";
import { person } from "../../../workflows/__tests__/helpers/step-harness";
import {
  settledForTests,
  settlementsRunningForTests,
} from "../out-of-date-notices";

// Kept per language, as every installation keeps translatable fields.
perLanguageStorageSuite();

/**
 * Set by a case: whether asking if a language is served fails. Every ask's entity is kept, so a
 * case can see which record it was judged on.
 */
const liveness = vi.hoisted(() => ({
  fails: false,
  entities: [] as unknown[],
}));

vi.mock("../../../versions/part-liveness", async original => {
  const real =
    await original<typeof import("../../../versions/part-liveness")>();
  return {
    ...real,
    readPartIsLive: (...args: Parameters<typeof real.readPartIsLive>) => {
      liveness.entities.push(args[0].entity);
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
  liveness.entities = [];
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
  ["read", "posts"],
  ["update", "posts"],
  ["read", "notice"],
  ["update", "notice"],
  ["read", "bulletin"],
  ["update", "bulletin"],
];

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
    singles: [
      // A Single with Draft/Published, published as one document as the posts are: no language
      // keeps a status of its own, so a due release decides for every language at once.
      defineSingle({
        slug: "notice",
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [text({ name: "title" }), text({ name: "body" })],
      }),
      // A localized Single, where each language keeps a status of its own: a due release
      // reveals the document, and a language still in draft stays unserved.
      defineSingle({
        slug: "bulletin",
        localized: true,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "body", localized: true }),
        ],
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

/** A save of a Single's `data` in `locale` by `userId`, the notice's unless `slug` says. */
async function saveNotice(
  locale: string,
  data: Record<string, unknown>,
  userId: string,
  slug = "notice"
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

/** A Single's table, the notice's unless `slug` says, and its one row's id. */
async function noticeRow(
  slug = "notice"
): Promise<{ table: string; id: string }> {
  const record = await container
    .get<SingleRegistryService>("singleRegistryService")
    .getSingleBySlug(slug);
  if (record === null) throw new Error(`no ${slug} Single`);
  const rows = await app().adapter.select<{ id: string }>(record.tableName, {
    columns: ["id"],
  });
  expect(rows).toHaveLength(1);
  return { table: record.tableName, id: rows[0].id };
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
  action: "publish" | "unpublish",
  scope: { kind: "collection" | "single"; slug: string } = {
    kind: "collection",
    slug: "posts",
  }
): Promise<void> {
  const t = app();
  const author = await seedPlainAuthor(t);
  await grantTo(t, author, "update", [scope.slug]);
  await grantTo(t, author, action, [scope.slug]);
  const release = await t.nextly.releases.create({ title: "Go live" });
  await t.nextly.releases.addMember({
    releaseId: release.id,
    scopeKind: scope.kind,
    scopeSlug: scope.slug,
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

/** The table of `slug`'s documents. */
async function tableOf(slug: string): Promise<string> {
  const record = await container
    .get<CollectionRegistryService>("collectionRegistryService")
    .getCollectionBySlug(slug);
  if (record === null) throw new Error(`no ${slug} collection`);
  return record.tableName;
}

/**
 * A document's main row status as stored, a post's unless `table` says: what a due release
 * decides over, unwritten until its run, so a case reads the release's decision and not a status
 * already written.
 */
async function storedStatusOf(id: string, table?: string): Promise<unknown> {
  const rows = await app().adapter.select<{ status: unknown }>(
    table ?? (await tableOf("posts")),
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
    it("tells of a draft once a due release reveals it to readers", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("posts", "draft");
      await save("posts", id, "ur", { body: "Hum" }, "tara");
      await save("posts", id, "en", { body: "We make better things." }, "pat");
      await settledForTests();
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

      await settledForTests();
      expect(await storedStatusOf(id)).toBe("draft");
      expect((await onlyItemOf("tara")).readAt).toBeNull();
    });

    it("tells of a draft its due release reveals once the release's run publishes it", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("posts", "draft");
      await save("posts", id, "ur", { body: "Hum" }, "tara");
      await save("posts", id, "en", { body: "We make better things." }, "pat");

      // Due, and served to readers, but nothing saved since: once every settlement has ended,
      // nobody is told yet.
      await dueRelease(id, "publish");
      await settledForTests();
      expect(await itemsOf("tara")).toEqual([]);

      // The run publishes the stored row, as the drain job performs it: its writes inside the
      // drain's own run record.
      await applyDueReleases({
        repository: new ReleasesRepository(app().adapter),
        mutations: createReleaseMutations({
          contentApi: app().nextly,
          lockServer: lockServerOf(app()),
        }),
        runAs: {
          findUser: async userId => ({ id: userId, isActive: true }),
          listRoleSlugs: async () => [],
        },
        runTarget: systemRunTargetFor(app().adapter),
      });
      await settledForTests();

      expect(await storedStatusOf(id)).toBe("published");
      expect((await onlyItemOf("tara")).readAt).toBeNull();
    });

    it("tells nobody of a published document a due release withdraws from readers", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("posts", "published");
      await save("posts", id, "ur", { body: "Hum" }, "tara");
      await save("posts", id, "en", { body: "We make better things." }, "pat");
      await settledForTests();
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

      await settledForTests();
      // Read as she left it: the change is one no reader is served.
      expect(await storedStatusOf(id)).toBe("published");
      expect((await onlyItemOf("tara")).readAt).not.toBeNull();
    });

    it("judges a collection's document on its record from the registry's row cache", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const id = await written("posts", "published");
      await save("posts", id, "ur", { body: "Hum" }, "tara");
      await settledForTests();
      // Every record the cached read hands out, kept as given.
      const registry = container.get<CollectionRegistryService>(
        "collectionRegistryService"
      );
      const cached = new Set<unknown>();
      const read = registry.getCollectionBySlugForRead.bind(registry);
      vi.spyOn(registry, "getCollectionBySlugForRead").mockImplementation(
        async slug => {
          const record = await read(slug);
          cached.add(record);
          return record;
        }
      );
      liveness.entities = [];

      await save("posts", id, "en", { body: "We make better things." }, "pat");
      await settledForTests();

      // Told, and judged on a record the cached read gave rather than one read afresh.
      expect((await onlyItemOf("tara")).readAt).toBeNull();
      expect(liveness.entities.length).toBeGreaterThan(0);
      expect(liveness.entities.every(entity => cached.has(entity))).toBe(true);
    });

    it("tells of a draft Single once a due release reveals it to readers", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      await saveNotice("en", { title: "Notice", body: "We open." }, "pat");
      await saveNotice("ur", { body: "Hum" }, "tara");
      await saveNotice("en", { body: "We open at nine." }, "pat");
      await settledForTests();
      // A draft nothing reveals is served to nobody.
      expect(await itemsOf("tara")).toEqual([]);

      const notice = await noticeRow();
      await dueRelease(notice.id, "publish", {
        kind: "single",
        slug: "notice",
      });
      await saveNotice("en", { body: "We open at ten." }, "pat");

      await settledForTests();
      expect(await storedStatusOf(notice.id, notice.table)).toBe("draft");
      expect((await onlyItemOf("tara")).readAt).toBeNull();
    });

    it("tells nobody of a draft language a due release reveals the Single of, until it is published", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      const saveBulletin = (
        locale: string,
        data: Record<string, unknown>,
        by: string
      ) => saveNotice(locale, data, by, "bulletin");
      await saveBulletin("en", { title: "Bulletin", body: "We open." }, "pat");
      await saveBulletin("ur", { body: "Hum" }, "tara");
      await saveBulletin("en", { body: "We open at nine." }, "pat");

      // The release reveals the document, but English keeps its own status, still a draft: readers
      // are not served it, so its change tells nobody.
      const bulletin = await noticeRow("bulletin");
      await dueRelease(bulletin.id, "publish", {
        kind: "single",
        slug: "bulletin",
      });
      await saveBulletin("en", { body: "We open at ten." }, "pat");
      await settledForTests();
      expect(await itemsOf("tara")).toEqual([]);

      // The release's run publishes every language: English is served, and its translator hears.
      await applyDueReleases({
        repository: new ReleasesRepository(app().adapter),
        mutations: createReleaseMutations({
          contentApi: app().nextly,
          lockServer: lockServerOf(app()),
        }),
        runAs: {
          findUser: async userId => ({ id: userId, isActive: true }),
          listRoleSlugs: async () => [],
        },
        runTarget: systemRunTargetFor(app().adapter),
      });
      await settledForTests();
      expect((await onlyItemOf("tara")).readAt).toBeNull();
    });

    it("tells nobody of a published Single a due release withdraws from readers", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "pat", EDITS);
      await saveNotice("en", { title: "Notice", body: "We open." }, "pat");
      await saveNotice("*", { status: "published" }, "pat");
      await saveNotice("ur", { body: "Hum" }, "tara");
      await saveNotice("en", { body: "We open at nine." }, "pat");
      await settledForTests();
      const told = await onlyItemOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });

      const notice = await noticeRow();
      await dueRelease(notice.id, "unpublish", {
        kind: "single",
        slug: "notice",
      });
      await saveNotice("en", { body: "We open at ten." }, "pat");

      await settledForTests();
      // Read as she left it: the change is one no reader is served.
      expect(await storedStatusOf(notice.id, notice.table)).toBe("published");
      expect((await onlyItemOf("tara")).readAt).not.toBeNull();
    });

    it("tells nobody of a change in a language the site removed before the change settled", async () => {
      await boot(dialect);
      await person(app(), "tara", EDITS);
      await person(app(), "finn", EDITS);
      const id = await written("posts", "published");
      await save("posts", id, "fr", { body: "Nous" }, "finn");
      const french = await handler().getEntry({
        collectionName: "posts",
        entryId: id,
        locale: "fr",
        overrideAccess: true,
      });
      // Tara's Urdu body is copied from the French.
      await save(
        "posts",
        id,
        "ur",
        {
          body: "Nous",
          _provenance: {
            body: {
              origin: "copy",
              sourceLocale: "fr",
              sourceRevision: (french.data as Record<string, unknown>)._rev,
            },
          },
        },
        "tara"
      );
      await save("posts", id, "fr", { body: "Nous faisons" }, "finn");
      await settledForTests();
      const told = await onlyItemOf("tara");
      await notices().markRead({ userId: "tara", ids: [told.id] });

      // French removed from the site once the next change has committed, before it settles.
      const registry = container.get<LanguageRegistry>("languageRegistry");
      const languages = registry.current.bind(registry);
      let hidden = 0;
      vi.spyOn(registry, "current").mockImplementation(() => {
        const now = languages();
        if (now === undefined || settlementsRunningForTests() === 0) return now;
        hidden += 1;
        return { ...now, locales: now.locales.filter(l => l.code !== "fr") };
      });
      const logged = vi.spyOn(getNextlyLogger(), "error");
      await save("posts", id, "fr", { body: "Nous faisons mieux" }, "finn");
      await settledForTests();

      // The settlement ran to its end with French gone from the site's list, failing nowhere: the
      // same change told Tara above, with French still on the site.
      expect(hidden).toBeGreaterThan(0);
      expect(logged).not.toHaveBeenCalledWith(
        expect.objectContaining({ kind: "translation-notice-failed" })
      );
      // Read as she left it: no reader can ask for the French any more.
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
      await settledForTests();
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
