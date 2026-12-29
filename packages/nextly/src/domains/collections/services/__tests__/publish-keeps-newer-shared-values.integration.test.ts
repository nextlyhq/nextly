/**
 * Publishing a language's pending change never puts back a shared value that
 * someone else published after the change began.
 *
 * A pending change holds a whole copy of the document, shared fields
 * included. Publishing it writes those shared values onto the live row, so a
 * change English began before Spanish published Article Count 13 would put
 * English's older count back. Each pending change records the version it
 * began from, its base; a shared field whose live value has moved off the
 * base is out of date, and the publish is refused, naming it. Taking the live
 * values brings the change up to date and moves its base, and the publish
 * then goes through.
 *
 * Every refusal is paired with what stayed live, and every success with what
 * went live: a refusal alone is satisfied by a publish that refuses
 * everything.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, number, text } from "../../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { CollectionEntryService } from "../../../../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../../../../services/collections-handler";

let handle: TestNextly | undefined;

afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

const COLLECTION = "articles";

async function boot(
  dialect: TestDialect,
  maxPerDoc: number | false = false
): Promise<CollectionEntryService> {
  handle = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: COLLECTION,
        localized: true,
        status: true,
        versions: { drafts: true, maxPerDoc },
        // The title is translated; the count and the note are shared by
        // every language.
        fields: [
          text({ name: "title" }),
          number({ name: "articleCount" }),
          text({ name: "note", localized: false }),
          // A rule that reads a sibling: the price may be written only while
          // the document's lock is open.
          text({ name: "lockState", localized: false }),
          number({
            name: "price",
            localized: false,
            access: {
              update: ({ data }) =>
                (data as { lockState?: unknown } | undefined)?.lockState ===
                "open",
            },
          }),
        ],
      }),
      // No languages: every field is the document's own.
      defineCollection({
        slug: "plain",
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "title" }), number({ name: "total" })],
      }),
    ],
    localization: { locales: ["en", "es"], defaultLocale: "en" },
  });
  return (
    handle.getService("collectionsHandler") as CollectionsHandler
  ).getEntryService() as CollectionEntryService;
}

function save(
  entries: CollectionEntryService,
  id: string,
  locale: string,
  body: Record<string, unknown>
) {
  return entries.updateEntry(
    { collectionName: COLLECTION, entryId: id, overrideAccess: true, locale },
    { ...body, _overwrite: true }
  );
}

/** A document live in English, and in Spanish unless told otherwise. */
async function live(
  entries: CollectionEntryService,
  { spanish = true }: { spanish?: boolean } = {}
): Promise<string> {
  const created = await entries.createEntry(
    { collectionName: COLLECTION, overrideAccess: true, locale: "en" },
    { title: "en title", articleCount: 10, status: "published" }
  );
  const id = (created.data as { id: string }).id;
  if (spanish) {
    expect(
      (
        await save(entries, id, "es", {
          title: "es title",
          status: "published",
        })
      ).success
    ).toBe(true);
  }
  return id;
}

async function liveValues(
  entries: CollectionEntryService,
  id: string,
  locale: string
): Promise<{ title: unknown; articleCount: unknown }> {
  const res = await entries.getEntry({
    collectionName: COLLECTION,
    entryId: id,
    overrideAccess: true,
    locale,
  });
  const data = res.data as { title?: unknown; articleCount?: unknown };
  return { title: data.title, articleCount: data.articleCount };
}

/** The snapshot of the pending change kept for `locale`. */
async function pendingSnapshot(
  entryId: string,
  locale: string
): Promise<Record<string, unknown>> {
  const [row] = await handle!.adapter.select<{ snapshot: unknown }>(
    "nextly_versions",
    {
      where: {
        and: [
          { column: "entryId", op: "=", value: entryId },
          { column: "locale", op: "=", value: locale },
          { column: "versionNo", op: "IS NULL" },
        ],
      },
    }
  );
  const snapshot =
    typeof row?.snapshot === "string"
      ? (JSON.parse(row.snapshot) as unknown)
      : row?.snapshot;
  return (snapshot ?? {}) as Record<string, unknown>;
}

async function pendingLocales(entryId: string): Promise<string[]> {
  const rows = await handle!.adapter.select<{ locale: string | null }>(
    "nextly_versions",
    {
      where: {
        and: [
          { column: "entryId", op: "=", value: entryId },
          { column: "isAutosave", op: "=", value: false },
          { column: "versionNo", op: "IS NULL" },
          { column: "status", op: "=", value: "draft" },
        ],
      },
    }
  );
  return rows.map(r => r.locale ?? "(none)").sort();
}

/** The version numbers a pending change's base is pinned to, by slot. */
async function basePins(
  entryId: string
): Promise<Array<{ slot: string; versionNo: number }>> {
  return handle!.adapter.select<{ slot: string; versionNo: number }>(
    "nextly_version_pins",
    {
      columns: ["slot", "versionNo"],
      where: {
        and: [
          { column: "entryId", op: "=", value: entryId },
          { column: "holder", op: "=", value: "shared-publish-base" },
        ],
      },
    }
  );
}

/** The 2026-10-15 walk up to the English publish. */
async function spanishPublishesThirteen(
  entries: CollectionEntryService
): Promise<string> {
  const id = await live(entries);
  // English begins a pending change while the count is 10.
  expect((await save(entries, id, "en", { title: "en edited" })).success).toBe(
    true
  );
  // Spanish publishes 13.
  expect((await save(entries, id, "es", { articleCount: 13 })).success).toBe(
    true
  );
  expect((await save(entries, id, "es", { status: "published" })).success).toBe(
    true
  );
  expect((await liveValues(entries, id, "es")).articleCount).toBe(13);
  return id;
}

function publish(entries: CollectionEntryService, id: string, locale: string) {
  return save(entries, id, locale, { status: "published" });
}

describe.each(getConfiguredTestDialects())(
  "publishing a pending change on %s",
  dialect => {
    it("refuses an English change older than Spanish's publish, naming the count, and keeps 13", async () => {
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);

      const refused = await publish(entries, id, "en");

      expect({
        success: refused.success,
        statusCode: refused.statusCode,
        publicData: refused.publicData,
      }).toEqual({
        success: false,
        statusCode: 409,
        publicData: {
          reason: "shared-fields-out-of-date",
          fields: ["articleCount"],
        },
      });
      // Nothing changed: 13 is live, English's title is not, and English's
      // pending change is still there to bring up to date.
      expect(await liveValues(entries, id, "en")).toEqual({
        title: "en title",
        articleCount: 13,
      });
      expect(await pendingLocales(id)).toEqual(["en"]);
    });

    it("recovers by retyping the live count and saving before publishing", async () => {
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);
      expect((await publish(entries, id, "en")).statusCode).toBe(409);

      // Retyped and saved first, then published: it goes through, and
      // English's own edit goes live with 13.
      expect(
        (await save(entries, id, "en", { articleCount: 13 })).success
      ).toBe(true);
      const published = await publish(entries, id, "en");
      expect(published.success).toBe(true);
      expect(await liveValues(entries, id, "en")).toEqual({
        title: "en edited",
        articleCount: 13,
      });
    });

    // The change is judged as the publish writes it: the stored change with
    // the request merged over it. A publish that retypes the live value of
    // the field the change is behind on writes nothing behind live, so it
    // goes through in one step. The plausible broken implementation judges
    // the stored change alone and refuses it.
    it("publishes an English change behind live in one step when the request retypes the live count", async () => {
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);

      const published = await save(entries, id, "en", {
        articleCount: 13,
        status: "published",
      });

      expect(published.success, JSON.stringify(published)).toBe(true);
      expect(await liveValues(entries, id, "en")).toEqual({
        title: "en edited",
        articleCount: 13,
      });
      expect(await pendingLocales(id)).toEqual([]);
    });

    // CONTROL: a request carrying a value other than live still writes over
    // Spanish's publish, so it is refused as the stored change alone is.
    it("still refuses a one-step publish whose request carries a value other than live", async () => {
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);

      const refused = await save(entries, id, "en", {
        articleCount: 14,
        status: "published",
      });

      expect(refused.statusCode).toBe(409);
      expect(refused.publicData).toMatchObject({
        reason: "shared-fields-out-of-date",
        fields: ["articleCount"],
      });
      expect(await liveValues(entries, id, "en")).toEqual({
        title: "en title",
        articleCount: 13,
      });
      expect(await pendingLocales(id)).toEqual(["en"]);
    });

    it("keeps the base where the change began when English saves again after Spanish's publish", async () => {
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);
      // A newer save of an unrelated, translated field does not make English's
      // old count current.
      expect(
        (await save(entries, id, "en", { title: "en edited again" })).success
      ).toBe(true);

      const refused = await publish(entries, id, "en");

      expect(refused.statusCode).toBe(409);
      expect(refused.publicData).toEqual({
        reason: "shared-fields-out-of-date",
        fields: ["articleCount"],
      });
      expect((await liveValues(entries, id, "en")).articleCount).toBe(13);
    });

    it("publishes once English takes the live values, and keeps 13", async () => {
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);

      const taken = await entries.takeLiveSharedValues({
        collectionName: COLLECTION,
        entryId: id,
        overrideAccess: true,
        locale: "en",
        version: { _overwrite: true },
      });
      expect(taken.success).toBe(true);
      expect(taken.data).toEqual({ taken: ["articleCount"], outOfDate: [] });
      // Saved as any save of the change is: a version history shows and a
      // restore can undo.
      const [newest] = await handle!.adapter.select<{
        status: string;
        locale: string | null;
        snapshot: unknown;
      }>("nextly_versions", {
        columns: ["status", "locale", "snapshot"],
        where: {
          and: [
            { column: "entryId", op: "=", value: id },
            { column: "versionNo", op: "IS NOT NULL" },
          ],
        },
        orderBy: [{ column: "versionNo", direction: "desc" }],
        limit: 1,
      });
      const snapshot =
        typeof newest!.snapshot === "string"
          ? (JSON.parse(newest!.snapshot) as Record<string, unknown>)
          : (newest!.snapshot as Record<string, unknown>);
      expect({
        status: newest!.status,
        locale: newest!.locale,
        articleCount: snapshot.articleCount,
        title: snapshot.title,
      }).toEqual({
        status: "draft",
        locale: "en",
        articleCount: 13,
        title: "en edited",
      });
      const published = await publish(entries, id, "en");

      expect(published.success).toBe(true);
      expect(await liveValues(entries, id, "en")).toEqual({
        title: "en edited",
        articleCount: 13,
      });
      expect(await pendingLocales(id)).toEqual([]);
    });

    // A field rule that reads a sibling is judged on the change as it will
    // be, the sibling included, not on the fields taken alone.
    it.each([
      ["leaves the lock open, so the price is taken", "open", ["price"], []],
      ["closes the lock, so the price is left", "closed", [], ["price"]],
    ])(
      "judges a sibling-dependent rule on the whole change: English %s",
      async (_label, lockState, taken, outOfDate) => {
        const entries = await boot(dialect);
        const id = await live(entries);
        expect(
          (await save(entries, id, "en", { lockState: "open", price: 10 }))
            .success
        ).toBe(true);
        expect((await publish(entries, id, "en")).success).toBe(true);
        expect(
          (await save(entries, id, "en", { title: "en edited", lockState }))
            .success
        ).toBe(true);
        expect((await save(entries, id, "es", { price: 13 })).success).toBe(
          true
        );
        expect((await publish(entries, id, "es")).success).toBe(true);

        const result = await entries.takeLiveSharedValues({
          collectionName: COLLECTION,
          entryId: id,
          locale: "en",
          // As the REST route asks: the document's update gate already
          // passed, and the field rules still apply.
          overrideAccess: false,
          routeAuthorized: true,
          user: { id: "u1" },
          version: { _overwrite: true },
        });

        expect(result.data, JSON.stringify(result)).toEqual({
          taken,
          outOfDate,
        });
      }
    );

    it("publishes a change whose shared values nobody else moved, its own edit included", async () => {
      const entries = await boot(dialect);
      const id = await live(entries);
      // English edits the shared count itself; nobody publishes meanwhile.
      expect(
        (
          await save(entries, id, "en", {
            title: "en edited",
            articleCount: 11,
          })
        ).success
      ).toBe(true);

      const published = await publish(entries, id, "en");

      expect(published.success).toBe(true);
      expect(await liveValues(entries, id, "en")).toEqual({
        title: "en edited",
        articleCount: 11,
      });
      // The base goes with the change it belonged to.
      expect(await basePins(id)).toEqual([]);
    });

    it("refuses a change saved without a base that differs from live, naming the field", async () => {
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);
      // A pending change saved before bases were recorded.
      await handle!.adapter.delete("nextly_version_pins", {
        and: [{ column: "entryId", op: "=", value: id }],
      });
      expect(await basePins(id)).toEqual([]);

      const refused = await publish(entries, id, "en");

      expect(refused.statusCode).toBe(409);
      expect(refused.publicData).toEqual({
        reason: "shared-fields-out-of-date",
        fields: ["articleCount"],
      });
      expect((await liveValues(entries, id, "en")).articleCount).toBe(13);
    });

    it("publishes a change saved without a base whose shared values match live", async () => {
      const entries = await boot(dialect);
      const id = await live(entries);
      expect(
        (await save(entries, id, "en", { title: "en edited" })).success
      ).toBe(true);
      await handle!.adapter.delete("nextly_version_pins", {
        and: [{ column: "entryId", op: "=", value: id }],
      });

      const published = await publish(entries, id, "en");

      expect(published.success).toBe(true);
      expect((await liveValues(entries, id, "en")).title).toBe("en edited");
    });

    it("holds a language not yet published's save of the shared count while English is live, and publishes English without it", async () => {
      const entries = await boot(dialect);
      // Spanish is not published, but English is, and shows the shared count: Spanish's save of
      // it waits in Spanish's pending change rather than writing the live row.
      const id = await live(entries, { spanish: false });
      expect(
        (await save(entries, id, "en", { title: "en edited" })).success
      ).toBe(true);
      expect(
        (
          await save(entries, id, "es", {
            title: "es",
            articleCount: 13,
            status: "draft",
          })
        ).success
      ).toBe(true);
      expect((await liveValues(entries, id, "en")).articleCount).toBe(10);
      expect(await pendingLocales(id)).toEqual(["en", "es"]);
      expect((await pendingSnapshot(id, "es")).articleCount).toBe(13);

      // English's own pending change goes live without the count Spanish holds, which waits.
      const published = await publish(entries, id, "en");

      expect(published.success).toBe(true);
      expect(await liveValues(entries, id, "en")).toEqual({
        title: "en edited",
        articleCount: 10,
      });
      expect(await pendingLocales(id)).toEqual(["es"]);
      expect((await pendingSnapshot(id, "es")).articleCount).toBe(13);
    });

    it("keeps a pending change's base through retention", async () => {
      // A cap of 2: the version English began from is soon among the oldest.
      const entries = await boot(dialect, 2);
      const id = await live(entries);
      expect(
        (await save(entries, id, "en", { title: "en edited" })).success
      ).toBe(true);
      const [pin] = await basePins(id);
      expect(pin).toBeDefined();
      for (const count of [11, 12, 13]) {
        expect(
          (await save(entries, id, "es", { articleCount: count })).success
        ).toBe(true);
        expect(
          (await save(entries, id, "es", { status: "published" })).success
        ).toBe(true);
      }

      const base = await handle!.adapter.select<{ versionNo: number }>(
        "nextly_versions",
        {
          columns: ["versionNo"],
          where: {
            and: [
              { column: "entryId", op: "=", value: id },
              { column: "versionNo", op: "=", value: pin!.versionNo },
            ],
          },
        }
      );
      expect(base).toHaveLength(1);
      // And it still answers the question it was kept for.
      const refused = await publish(entries, id, "en");
      expect(refused.publicData).toEqual({
        reason: "shared-fields-out-of-date",
        fields: ["articleCount"],
      });
    });

    it("names a shared text whose new value differs only in spacing from JSON", async () => {
      // Text that happens to look like JSON is text: a different spelling is
      // a different value, and putting the old one back is a reversion.
      const entries = await boot(dialect);
      const id = await live(entries);
      expect((await save(entries, id, "en", { note: '{"a":1}' })).success).toBe(
        true
      );
      expect((await publish(entries, id, "en")).success).toBe(true);
      expect(
        (await save(entries, id, "en", { title: "en edited" })).success
      ).toBe(true);
      expect(
        (await save(entries, id, "es", { note: '{ "a": 1 }' })).success
      ).toBe(true);
      expect((await publish(entries, id, "es")).success).toBe(true);

      const refused = await publish(entries, id, "en");

      expect(refused.statusCode).toBe(409);
      expect(refused.publicData).toEqual({
        reason: "shared-fields-out-of-date",
        fields: ["note"],
      });
    });

    it("keeps the base an in-place save made current when retention keeps one version", async () => {
      // With a cap of 1, the version that matches live is the one the next
      // save's retention would prune; recorded first, it is kept.
      const entries = await boot(dialect, 1);
      const id = await live(entries, { spanish: false });
      expect(
        (
          await save(entries, id, "es", {
            title: "es",
            articleCount: 13,
            status: "draft",
          })
        ).success
      ).toBe(true);
      // English changes the count itself; nobody publishes meanwhile.
      expect(
        (await save(entries, id, "en", { articleCount: 14 })).success
      ).toBe(true);

      const published = await publish(entries, id, "en");

      expect(published.success).toBe(true);
      expect((await liveValues(entries, id, "en")).articleCount).toBe(14);
    });

    it("still refuses writing every language while a language holds a change", async () => {
      // A collection has no publish of every language that applies pending
      // changes: the every-language write refuses, so no shared value moves.
      const entries = await boot(dialect);
      const id = await spanishPublishesThirteen(entries);

      const refused = await entries.updateEntry(
        {
          collectionName: COLLECTION,
          entryId: id,
          overrideAccess: true,
          locale: "*",
        },
        { status: "published", _overwrite: true }
      );

      expect(refused.statusCode).toBe(409);
      expect((await liveValues(entries, id, "en")).articleCount).toBe(13);
      expect(await pendingLocales(id)).toEqual(["en"]);
    });

    it("says there is no pending change to bring up to date, as a missing resource", async () => {
      const entries = await boot(dialect);
      const id = await live(entries);

      const missing = await entries.takeLiveSharedValues({
        collectionName: COLLECTION,
        entryId: id,
        overrideAccess: true,
        locale: "en",
        version: { _overwrite: true },
      });

      expect({ statusCode: missing.statusCode, code: missing.code }).toEqual({
        statusCode: 404,
        code: "NOT_FOUND",
      });
    });

    it("refuses taking live values for a document without languages, and keeps its pending change", async () => {
      // Nothing there is shared with another language, so there is nothing
      // to take; a take would only overwrite the editor's own pending edits.
      const entries = await boot(dialect);
      const created = await entries.createEntry(
        { collectionName: "plain", overrideAccess: true },
        { title: "live", total: 1, status: "published" }
      );
      const id = (created.data as { id: string }).id;
      expect(
        (
          await entries.updateEntry(
            { collectionName: "plain", entryId: id, overrideAccess: true },
            { title: "pending", total: 2, _overwrite: true }
          )
        ).success
      ).toBe(true);

      const refused = await entries.takeLiveSharedValues({
        collectionName: "plain",
        entryId: id,
        overrideAccess: true,
      });

      expect(refused.statusCode).toBe(409);
      const draft = await entries.getEntry({
        collectionName: "plain",
        entryId: id,
        overrideAccess: true,
        includeWorkingDraft: true,
      });
      expect(draft.data).toMatchObject({ title: "pending", total: 2 });
    });
  }
);
