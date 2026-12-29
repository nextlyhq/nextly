/**
 * A collection delete rule that answers a filter deletes only the entries the
 * filter matches.
 *
 * Asked as a signed-in user holding the read and delete permissions, so the
 * rule is what narrows the caller: an entry the filter matches is deleted, and
 * one it does not match is refused and left in place. The refusal is the
 * missing entry's 404 where the caller may not read the entry either, and a
 * 403 in words where it may.
 *
 * Through the Direct API and through a delete inside the caller's own
 * transaction, the way a plugin service deletes.
 *
 * On every database the run is configured for: SQLite always, PostgreSQL and
 * MySQL where their test URLs are set.
 *
 * @module domains/collections/__tests__/write-rule-filter-limits-deletes.integration.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { keptSnapshot } from "../../../__tests__/helpers/kept-snapshot";
import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { clearRuleFilterReports } from "../../../auth/access/rule-answer";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import { consoleLogger } from "../../../shared/types";

// Integration files share fixed system-table names, so this file keeps its
// own collection slugs.
const POSTS = "writefilter_posts";
// The same delete rule over a collection anyone signed in may read, so an
// entry outside the delete filter is one the caller can still see.
const OPEN_POSTS = "writefilter_open_posts";
// A read rule that answers a filter of its own, over a different field, so
// whether the caller may read an entry is decided by that entry's values.
const TEAM_POSTS = "writefilter_team_posts";
// Rules whose filter names a field the collection does not have, as a rule
// written against a field since removed would.
const GONE_POSTS = "writefilter_gone_posts";
// A delete rule whose filter names a field inside a field group, which a
// rule's filter may not do yet.
const GROUPED_POSTS = "writefilter_grouped_posts";
// The same over a field the field group does not have.
const GONE_GROUPED_POSTS = "writefilter_gone_grouped_posts";
const SEO = "writefilter_seo";

const AUTHOR = "writefilter-author";
const OTHER = "writefilter-other";

/** "Only the caller's own": a filter over the entry's `owner`. */
const ownEntries = ({ user }: { user: { id: string } | null }) =>
  ({ owner: { equals: user?.id ?? "" } }) as unknown as boolean;

/** A filter over a field the collection does not declare. */
const namesAGoneField = () =>
  ({ retiredOwner: { equals: AUTHOR } }) as unknown as boolean;

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  clearRuleFilterReports();
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    fieldGroups: [
      defineFieldGroup({ slug: SEO, fields: [text({ name: "metaTitle" })] }),
    ],
    collections: [
      defineCollection({
        slug: GROUPED_POSTS,
        access: {
          read: () => true,
          delete: () =>
            ({ "seo.metaTitle": { equals: "mine" } }) as unknown as boolean,
        },
        fields: [
          text({ name: "title" }),
          text({ name: "owner" }),
          fieldGroup({ name: "seo", component: SEO }),
        ],
      }),
      defineCollection({
        slug: GONE_GROUPED_POSTS,
        access: {
          read: () => true,
          delete: () =>
            ({ "seo.gone": { equals: "mine" } }) as unknown as boolean,
        },
        fields: [
          text({ name: "title" }),
          text({ name: "owner" }),
          fieldGroup({ name: "seo", component: SEO }),
        ],
      }),
      defineCollection({
        slug: POSTS,
        access: { read: ownEntries, delete: ownEntries },
        fields: [text({ name: "title" }), text({ name: "owner" })],
      }),
      defineCollection({
        slug: OPEN_POSTS,
        access: { read: () => true, delete: ownEntries },
        fields: [text({ name: "title" }), text({ name: "owner" })],
      }),
      defineCollection({
        slug: TEAM_POSTS,
        access: {
          read: () => ({ team: { equals: "public" } }) as unknown as boolean,
          delete: ownEntries,
        },
        fields: [
          text({ name: "title" }),
          text({ name: "owner" }),
          text({ name: "team" }),
        ],
      }),
      defineCollection({
        slug: GONE_POSTS,
        access: { read: namesAGoneField, delete: namesAGoneField },
        fields: [text({ name: "title" }), text({ name: "owner" })],
      }),
    ],
  });
  // A code rule only narrows a permission, so the author holds both.
  const all = [
    POSTS,
    OPEN_POSTS,
    TEAM_POSTS,
    GONE_POSTS,
    GROUPED_POSTS,
    GONE_GROUPED_POSTS,
  ];
  await userWhoMay(current, AUTHOR, "read", all);
  await grantTo(current, AUTHOR, "delete", all);
  return current;
}

/** The author's own entry and another's, in `collection`. */
async function seed(
  t: TestNextly,
  collection: string
): Promise<{ own: string; others: string }> {
  const own = await t.nextly.create({
    collection,
    data: { title: "mine", owner: AUTHOR },
  });
  const others = await t.nextly.create({
    collection,
    data: { title: "theirs", owner: OTHER },
  });
  return { own: String(own.item.id), others: String(others.item.id) };
}

const asAuthor = {
  overrideAccess: false,
  user: { id: AUTHOR },
} as const;

/** The error a Direct API call threw, or `undefined` where it succeeded. */
async function errorOf(call: () => Promise<unknown>): Promise<NextlyError> {
  try {
    await call();
  } catch (error) {
    if (NextlyError.is(error)) return error;
    throw error;
  }
  throw new Error("the call succeeded");
}

async function stillThere(
  t: TestNextly,
  collection: string,
  id: string
): Promise<boolean> {
  const found = await t.nextly.find({
    collection,
    where: { id: { equals: id } },
  });
  return found.items.length === 1;
}

// Every dialect configured for the run: the cases whose SQL differs between
// databases (the filter's match, the read rule's own match, the bulk path, the
// transaction's lock) run on each; the cases that only decide between answers
// already matched run once, on SQLite, as they run the same code everywhere.
const dialects = getConfiguredTestDialects();

describe.each(dialects)("a delete rule that answers a filter (%s)", dialect => {
  const onSqliteOnly = it.skipIf(dialect !== "sqlite");

  it("deletes an entry the filter matches", async () => {
    const t = await boot(dialect);
    const { own } = await seed(t, POSTS);

    await t.nextly.delete({ collection: POSTS, id: own, ...asAuthor });

    expect(await stillThere(t, POSTS, own)).toBe(false);
  });

  onSqliteOnly(
    "answers an entry outside the filter the caller may not read as missing, and leaves it",
    async () => {
      const t = await boot(dialect);
      const { others } = await seed(t, POSTS);

      const refused = await errorOf(() =>
        t.nextly.delete({ collection: POSTS, id: others, ...asAuthor })
      );
      const missing = await errorOf(() =>
        t.nextly.delete({
          collection: POSTS,
          id: "00000000-0000-4000-8000-000000000000",
          ...asAuthor,
        })
      );

      expect(refused.statusCode).toBe(404);
      expect(refused.code).toBe("NOT_FOUND");
      // The entry outside the filter reads exactly as one that does not exist.
      expect(refused.publicMessage).toBe(missing.publicMessage);
      expect(refused.publicData).toEqual(missing.publicData);
      expect(await stillThere(t, POSTS, others)).toBe(true);
    }
  );

  onSqliteOnly(
    "refuses an entry outside the filter the caller may read with a 403, and leaves it",
    async () => {
      const t = await boot(dialect);
      const { others } = await seed(t, OPEN_POSTS);

      const refused = await errorOf(() =>
        t.nextly.delete({ collection: OPEN_POSTS, id: others, ...asAuthor })
      );

      expect(refused.statusCode).toBe(403);
      expect(refused.code).toBe("FORBIDDEN");
      expect(await stillThere(t, OPEN_POSTS, others)).toBe(true);
    }
  );

  it("deletes the matching entry of a bulk delete by ids, and fails the other, leaving it", async () => {
    // Each id is judged as a single delete judges it: the filter is matched
    // against the entry, so the author's own is deleted, and another's, which
    // the author may read, fails as forbidden.
    const t = await boot(dialect);
    const { own, others } = await seed(t, OPEN_POSTS);

    const result = await t.nextly.bulkDelete({
      collection: OPEN_POSTS,
      ids: [own, others],
      ...asAuthor,
    });

    expect(result.successes.map(s => s.id)).toEqual([own]);
    expect(result.failures.map(f => [f.id, f.code])).toEqual([
      [others, "FORBIDDEN"],
    ]);
    expect(await stillThere(t, OPEN_POSTS, own)).toBe(false);
    expect(await stillThere(t, OPEN_POSTS, others)).toBe(true);
  });

  it("asks whether the caller may read the entry itself, by the read rule's filter", async () => {
    // The read rule's filter decides per entry: another's entry in the public
    // team is one the author can see, so its refusal is a 403, and another's in
    // a team the read filter withholds is answered as missing.
    const t = await boot(dialect);
    const seen = await t.nextly.create({
      collection: TEAM_POSTS,
      data: { title: "theirs, public", owner: OTHER, team: "public" },
    });
    const unseen = await t.nextly.create({
      collection: TEAM_POSTS,
      data: { title: "theirs, staff", owner: OTHER, team: "staff" },
    });

    const readable = await errorOf(() =>
      t.nextly.delete({
        collection: TEAM_POSTS,
        id: String(seen.item.id),
        ...asAuthor,
      })
    );
    const unreadable = await errorOf(() =>
      t.nextly.delete({
        collection: TEAM_POSTS,
        id: String(unseen.item.id),
        ...asAuthor,
      })
    );

    expect(readable.statusCode).toBe(403);
    expect(unreadable.statusCode).toBe(404);
    expect(await stillThere(t, TEAM_POSTS, String(seen.item.id))).toBe(true);
    expect(await stillThere(t, TEAM_POSTS, String(unseen.item.id))).toBe(true);
  });

  onSqliteOnly(
    "matches nothing with a filter it cannot build, answering the entry as missing",
    async () => {
      // A filter naming a field the collection no longer has is the rule's
      // fault, not the caller's: it deletes nothing, and is answered as the
      // entry's absence rather than as an error naming the field.
      const t = await boot(dialect);
      const { own } = await seed(t, GONE_POSTS);

      const refused = await errorOf(() =>
        t.nextly.delete({ collection: GONE_POSTS, id: own, ...asAuthor })
      );

      expect(refused.statusCode).toBe(404);
      expect(refused.code).toBe("NOT_FOUND");
      expect(refused.publicMessage).not.toContain("retiredOwner");
      expect(await stillThere(t, GONE_POSTS, own)).toBe(true);
    }
  );

  onSqliteOnly.each([
    ["a field", GROUPED_POSTS],
    ["a field that isn't there", GONE_GROUPED_POSTS],
  ])(
    "refuses a filter on %s inside a field group, reporting it, and deletes nothing",
    async (_name, slug) => {
      const t = await boot(dialect);
      const report = vi
        .spyOn(consoleLogger, "error")
        .mockImplementation(() => {});
      const made = await t.nextly.create({
        collection: slug,
        data: { title: "mine", owner: AUTHOR, seo: { metaTitle: "mine" } },
      });
      const id = String(made.item.id);

      const refused = await errorOf(() =>
        t.nextly.delete({ collection: slug, id, ...asAuthor })
      );

      // Matches nothing, though the entry's own value would match: such a
      // filter is refused, not built. The caller may read the entry, so it is
      // told in words.
      expect(refused.statusCode).toBe(403);
      expect(await stillThere(t, slug, id)).toBe(true);
      const reports = report.mock.calls.map(call => String(call[0]));
      expect(
        reports.filter(
          line =>
            line.includes(`delete rule of "${slug}"`) &&
            line.includes("FILTER_COMPONENT_IN_RULE")
        )
      ).toHaveLength(1);
      report.mockRestore();
    }
  );

  onSqliteOnly(
    "deletes nothing by query under a filter on a field its field group doesn't have, and reports it",
    async () => {
      const t = await boot(dialect);
      const report = vi
        .spyOn(consoleLogger, "error")
        .mockImplementation(() => {});
      const { own } = await seed(t, GONE_GROUPED_POSTS);
      const entries = t
        .getService("collectionsHandler")
        .getEntryService() as CollectionEntryService;

      const result = await entries.bulkDeleteByQuery({
        collectionName: GONE_GROUPED_POSTS,
        where: { title: { equals: "mine" } },
        ...asAuthor,
      } as never);

      expect(result).toMatchObject({ successCount: 0 });
      expect(await stillThere(t, GONE_GROUPED_POSTS, own)).toBe(true);
      const reports = report.mock.calls.map(call => String(call[0]));
      expect(
        reports.filter(
          line =>
            line.includes(GONE_GROUPED_POSTS) &&
            line.includes("FILTER_COMPONENT_IN_RULE")
        )
      ).toHaveLength(1);
      report.mockRestore();
    }
  );

  it("limits a delete inside the caller's transaction to the matching entries", async () => {
    const t = await boot(dialect);
    const { own, others } = await seed(t, OPEN_POSTS);
    const entries = t
      .getService("collectionsHandler")
      .getEntryService() as CollectionEntryService;
    type Deleted = Awaited<
      ReturnType<CollectionEntryService["deleteEntryInTransaction"]>
    >;

    const deletedOwn = await t.adapter.transaction<Deleted>(tx =>
      entries.deleteEntryInTransaction(tx, {
        collectionName: OPEN_POSTS,
        entryId: own,
        user: { id: AUTHOR },
      })
    );
    const refusal = await t.adapter
      .transaction<Deleted>(tx =>
        entries.deleteEntryInTransaction(tx, {
          collectionName: OPEN_POSTS,
          entryId: others,
          user: { id: AUTHOR },
        })
      )
      .then(
        (result): { result?: Deleted; error?: unknown } => ({ result }),
        (error: unknown): { result?: Deleted; error?: unknown } => ({ error })
      );

    expect(deletedOwn.success).toBe(true);
    expect(await stillThere(t, OPEN_POSTS, own)).toBe(false);
    // Refused either way it reaches the caller: a returned failure or a
    // thrown one, each a 403 for an entry the caller may read.
    const status =
      refusal.result?.statusCode ??
      (NextlyError.is(refusal.error) ? refusal.error.statusCode : undefined);
    expect(refusal.result?.success ?? false).toBe(false);
    expect(status).toBe(403);
    expect(await stillThere(t, OPEN_POSTS, others)).toBe(true);
  });
});

describe.each(dialects)(
  "a delete rule's filter on a collection with languages (%s)",
  dialect => {
    const LOCALIZED = "writefilter_localized_posts";

    it("asks whether the caller may read the entry as a plain read, not in every language", async () => {
      // A delete acts on every language, so its own rule is told all of them.
      // Whether the caller may read the entry is a plain read's question, in
      // the default language and its fallbacks: this read rule lets the caller
      // read in one language, and an every-language read would refuse it.
      current = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: LOCALIZED,
            localized: true,
            access: {
              read: ({ locales }: { locales: string[] }) => locales.length <= 1,
              delete: ownEntries,
            },
            fields: [
              text({ name: "title" }),
              text({ name: "owner", localized: false }),
            ],
          }),
        ],
      });
      await userWhoMay(current, AUTHOR, "read", [LOCALIZED]);
      await grantTo(current, AUTHOR, "delete", [LOCALIZED]);
      const { others } = await seed(current, LOCALIZED);
      const t = current;

      const refused = await errorOf(() =>
        t.nextly.delete({ collection: LOCALIZED, id: others, ...asAuthor })
      );

      expect(refused.statusCode).toBe(403);
      expect(await stillThere(t, LOCALIZED, others)).toBe(true);
    });

    it("answers an entry outside the filter as missing where a plain read hides it through a fallback language", async () => {
      // The default language falls back to French here, so a plain read judges
      // the read rule's filter in English and in French. The entry matches it
      // in English only, so that read hides it, and a delete outside the delete
      // filter answers it as missing rather than revealing it with a 403.
      const FALLING_BACK = "writefilter_fallback_posts";
      current = await createTestNextly({
        dialect,
        localization: {
          locales: [{ code: "en", fallbackLocale: "fr" }, "fr"],
          defaultLocale: "en",
        },
        collections: [
          defineCollection({
            slug: FALLING_BACK,
            localized: true,
            access: {
              read: () =>
                ({ title: { equals: "shown" } }) as unknown as boolean,
              delete: ownEntries,
            },
            fields: [
              text({ name: "title" }),
              text({ name: "owner", localized: false }),
            ],
          }),
        ],
      });
      const t = current;
      await userWhoMay(t, AUTHOR, "read", [FALLING_BACK]);
      await grantTo(t, AUTHOR, "delete", [FALLING_BACK]);
      const created = await t.nextly.create({
        collection: FALLING_BACK,
        data: { title: "shown", owner: OTHER },
      });
      const others = String(created.item.id);
      await t.nextly.update({
        collection: FALLING_BACK,
        id: others,
        locale: "fr",
        data: { title: "hidden", _overwrite: true },
      } as never);

      // The control: the author's plain read hides the entry.
      const read = await errorOf(() =>
        t.nextly.findByID({ collection: FALLING_BACK, id: others, ...asAuthor })
      );
      const refused = await errorOf(() =>
        t.nextly.delete({ collection: FALLING_BACK, id: others, ...asAuthor })
      );

      expect(read.statusCode).toBe(404);
      expect(refused.statusCode).toBe(404);
      expect(refused.code).toBe("NOT_FOUND");
      expect(await stillThere(t, FALLING_BACK, others)).toBe(true);
    });
  }
);

// The databases that lock a row a transaction reads. On MySQL the transaction
// is opened at REPEATABLE READ, which fixes its snapshot at its first read, so
// there a row seen early can differ from the row a later lock holds; PostgreSQL's
// READ COMMITTED reads afresh, and the case pins its locking read alike.
const lockingDialects = getConfiguredTestDialects().filter(
  dialect => dialect !== "sqlite"
);

describe.skipIf(lockingDialects.length === 0).each(lockingDialects)(
  "a delete rule's filter inside the caller's transaction (%s)",
  dialect => {
    it("refuses an entry another writer moved out of the filter after the transaction first read it", async () => {
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: OPEN_POSTS,
            access: { read: () => true, delete: ownEntries },
            fields: [text({ name: "title" }), text({ name: "owner" })],
          }),
        ],
      });
      const t = current;
      await userWhoMay(t, AUTHOR, "read", [OPEN_POSTS]);
      await grantTo(t, AUTHOR, "delete", [OPEN_POSTS]);
      const { own } = await seed(t, OPEN_POSTS);
      const entries = t
        .getService("collectionsHandler")
        .getEntryService() as CollectionEntryService;
      type Deleted = Awaited<
        ReturnType<CollectionEntryService["deleteEntryInTransaction"]>
      >;

      // Another writer gives the entry away and commits. Chained here, before
      // the transaction opens, it runs outside the transaction's flow, on a
      // connection of its own, as a concurrent request would.
      let release: () => void = () => undefined;
      const released = new Promise<void>(resolve => {
        release = resolve;
      });
      const givenAway = released.then(() =>
        t.nextly.update({
          collection: OPEN_POSTS,
          id: own,
          // Over whatever is stored: the race is with the delete's rule, not
          // with another version of the entry.
          data: { owner: OTHER, _overwrite: true },
        })
      );

      const refusal = await t.adapter
        .transaction<Deleted>(async tx => {
          // The transaction's first read, which fixes its snapshot while the
          // entry is still the author's.
          await tx.selectOne(`dc_${OPEN_POSTS}`, {
            where: { and: [{ column: "id", op: "=", value: own }] },
          });
          // The other writer commits before the delete takes its lock.
          release();
          await givenAway;
          return entries.deleteEntryInTransaction(tx, {
            collectionName: OPEN_POSTS,
            entryId: own,
            user: { id: AUTHOR },
          });
        }, keptSnapshot(dialect))
        .then(
          (result): { result?: Deleted; error?: unknown } => ({ result }),
          (error: unknown): { result?: Deleted; error?: unknown } => ({
            error,
          })
        );

      const status =
        refusal.result?.statusCode ??
        (NextlyError.is(refusal.error) ? refusal.error.statusCode : undefined);
      expect(refusal.result?.success ?? false).toBe(false);
      expect(status).toBe(403);
      expect(await stillThere(t, OPEN_POSTS, own)).toBe(true);
    });
  }
);
