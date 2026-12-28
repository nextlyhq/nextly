/**
 * What core services read inside a plugin's own `ctx.db.transaction`.
 *
 * Their reads run on the transaction's connection (`runReadsInTransaction`,
 * as plain reads), so a read sees what the transaction wrote, and a core
 * write the work makes joins the transaction and goes back with it. A save's
 * own checks under its row lock still decide: the version a save is judged
 * by is read under the lock, so another writer's save committed after the
 * plugin's first read is still found, though a plain read on MySQL answers
 * from the transaction's snapshot.
 *
 * PostgreSQL and MySQL are the evidence: a read through the pool there runs
 * on another connection, blind to the transaction's writes. SQLite has one
 * connection, so its leg is the control that the fixture reaches each path.
 *
 * @module plugins/__tests__/plugin-transaction-reads.integration.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../config";
import { storedEpochRevision } from "../../__tests__/fixtures/epoch-row";
import {
  grantTo,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { documentRequests } from "../../domains/field-groups/__tests__/helpers/document-requests";
import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../domains/i18n/per-language-storage";
import type { VersionsDbApi } from "../../domains/versions/db-api";
import { VersionsRepository } from "../../domains/versions/versions-repository";
import { setWebhookAuditEnabled } from "../../domains/webhooks/recording-activation";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { definePlugin, type PluginContext } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const NOTES = "ptr_notes";
const HELD = "ptr_held";
const LANGUAGES = "ptr_languages";
const TEXTS = "ptr_texts";
const DELETES = "ptr_deletes";
const RULED = "ptr_ruled";
const SHARED = "ptr_shared";

/** The languages a delete of DELETES was asked in. */
const deleteAsked: unknown[] = [];

let current: TestNextly | undefined;
/** What a case set for itself, put back after it. */
const teardowns: (() => void)[] = [];
function onTeardown(undo: () => void): void {
  teardowns.push(undo);
}
afterEach(async () => {
  for (const undo of teardowns.splice(0)) undo();
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

/**
 * Opens the next transaction the adapter begins as REPEATABLE READ on MySQL,
 * by name: MySQL's default level, named so the case keeps proving what it
 * proves under a snapshot whatever level Nextly's own MySQL transactions
 * take. Elsewhere nothing changes.
 */
function nextTransactionRepeatableRead(
  t: TestNextly,
  dialect: TestDialect
): void {
  if (dialect !== "mysql") return;
  const adapter = t.adapter as unknown as {
    transaction(work: unknown, options?: object): Promise<unknown>;
  };
  const original = adapter.transaction.bind(adapter);
  vi.spyOn(adapter, "transaction").mockImplementationOnce((work, options) =>
    original(work, { ...options, isolationLevel: "repeatable read" })
  );
}

/** A site, and the plugin context it started. */
async function boot(
  dialect: TestDialect
): Promise<{ t: TestNextly; ctx: PluginContext }> {
  let ctx: PluginContext | undefined;
  current = await createTestNextly({
    dialect,
    localization: { locales: ["en", "fr"], defaultLocale: "en" },
    plugins: [
      definePlugin({
        name: "@test/plugin-transaction-reads-through",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(captured) {
          ctx = captured;
        },
      }),
    ],
    collections: [
      defineCollection({
        slug: NOTES,
        access: { create: () => true, read: () => true, update: () => true },
        fields: [text({ name: "title" })],
      }),
      // Drafts beside a published copy: a published entry's save is held. Two fields, so a held
      // save of one leaves the other as the working draft holds it.
      defineCollection({
        slug: HELD,
        status: true,
        versions: { drafts: true },
        access: { create: () => true, read: () => true, update: () => true },
        fields: [text({ name: "title" }), text({ name: "summary" })],
      }),
      // Translated, with no lifecycle: every save is written in place, and its event is told the
      // document it replaced.
      defineCollection({
        slug: TEXTS,
        localized: true,
        access: { create: () => true, read: () => true, update: () => true },
        fields: [text({ name: "title", localized: true })],
      }),
      // Translated, its delete asked in each language the entry holds.
      defineCollection({
        slug: DELETES,
        localized: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          delete: ({ locale }: { locale?: string }) => {
            deleteAsked.push(locale);
            return true;
          },
        },
        fields: [text({ name: "title", localized: true })],
      }),
      // As LANGUAGES, with a shared value beside the translated one.
      defineCollection({
        slug: SHARED,
        status: true,
        localized: true,
        versions: { drafts: true },
        access: { create: () => true, read: () => true, update: () => true },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "tagline", localized: false }),
        ],
      }),
      // As LANGUAGES, with a publish rule that allows English alone.
      defineCollection({
        slug: RULED,
        status: true,
        localized: true,
        versions: { drafts: true },
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: ({ locale }: { locale?: string }) => locale === "en",
        },
        fields: [text({ name: "title", localized: true })],
      }),
      // Each language published on its own, with drafts: a live language's save is held.
      defineCollection({
        slug: LANGUAGES,
        status: true,
        localized: true,
        versions: { drafts: true },
        access: { create: () => true, read: () => true, update: () => true },
        fields: [text({ name: "title", localized: true })],
      }),
    ],
  });
  if (!ctx) throw new Error("the plugin never started");
  return { t: current, ctx };
}

/** A note, made outside any transaction. */
async function noteOf(t: TestNextly, title: string): Promise<string> {
  const made = (await t.nextly.create({
    collection: NOTES,
    overrideAccess: true,
    data: { title },
  } as never)) as unknown as { item: { id: string | number } };
  return String(made.item.id);
}

/** A note's title as it is stored, read outside any transaction. */
async function storedTitle(t: TestNextly, id: string): Promise<unknown> {
  const row = (await t.nextly.findByID({
    collection: NOTES,
    id,
    overrideAccess: true,
  } as never)) as unknown as Record<string, unknown>;
  return row["title"];
}

/**
 * An entry of `slug` (LANGUAGES unless named) as stored: the shared part's status (the entry's own), then each
 * language's, read from the tables rather than through a read path that judges them.
 */
async function partStates(
  t: TestNextly,
  dialect: TestDialect,
  id: string,
  slug: string = LANGUAGES
): Promise<Record<string, string>> {
  const q = (name: string) =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const table = `dc_${slug}`;
  const [main] = await t.adapter.executeQuery<{ status: string }>(
    `SELECT ${q("status")} AS status FROM ${q(table)} WHERE ${q("id")} = '${id}'`
  );
  const languages = await t.adapter.executeQuery<{
    locale: string;
    status: string;
  }>(
    `SELECT ${q("_locale")} AS locale, ${q("_status")} AS status FROM ${q(`${table}_locales`)} WHERE ${q("_parent")} = '${id}' ORDER BY ${q("_locale")}`
  );
  return {
    shared: main?.status ?? "",
    ...Object.fromEntries(languages.map(row => [row.locale, row.status])),
  };
}

describe.each(getConfiguredTestDialects())(
  "core-service reads inside a plugin's transaction (integration, %s)",
  dialect => {
    it("sees what the transaction wrote", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await noteOf(t, "before");

      const seen = await ctx.db.transaction(async () => {
        await ctx.services.collections.updateEntry(
          NOTES,
          id,
          { title: "written inside", _overwrite: true },
          { as: "system" }
        );
        return ctx.services.collections.findEntryById(NOTES, id, {
          as: "system",
        });
      });

      expect((seen as { title?: unknown }).title).toBe("written inside");
    }, 60_000);

    it("takes a core write back with the transaction when the plugin gives up", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await noteOf(t, "before");
      const givesUp = new Error("the plugin gives up");

      const outcome = await ctx.db
        .transaction(async () => {
          await ctx.services.collections.updateEntry(
            NOTES,
            id,
            { title: "undone", _overwrite: true },
            { as: "system" }
          );
          throw givesUp;
        })
        .then(
          () => "committed",
          (error: unknown) => error
        );

      expect(outcome).toBe(givesUp);
      expect(await storedTitle(t, id)).toBe("before");
    }, 60_000);

    // A second connection, as below. The status a save is held or made live
    // by is read under its row lock as committed now: on MySQL a plain read
    // there would answer from the snapshot the transaction's first read took,
    // from before another writer's publish. The plugin's transaction is opened
    // REPEATABLE READ on MySQL by name (`nextTransactionRepeatableRead`), so
    // the case keeps proving the read under the lock whatever level Nextly's
    // own MySQL transactions take. Under READ COMMITTED (PostgreSQL) the save
    // is judged on the published entry and held as a draft; under the
    // snapshot (MySQL) it was judged as a draft's save, and the entry, read
    // under the lock as published, refuses it, to be saved again.
    it.skipIf(dialect === "sqlite")(
      "keeps an entry another writer published after the transaction read it as published",
      async () => {
        const { t, ctx } = await boot(dialect);
        const made = (await t.nextly.create({
          collection: HELD,
          overrideAccess: true,
          data: { title: "draft", status: "draft" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));

        // The plugin reads the entry, still a draft, and saves it once
        // another writer has published it, naming no status.
        nextTransactionRepeatableRead(t, dialect);
        const saving = ctx.db.transaction(async () => {
          await ctx.services.collections.findEntryById(HELD, id, {
            as: "system",
          });
          opened();
          await gate;
          await ctx.services.collections.updateEntry(
            HELD,
            id,
            { title: "the plugin's", _overwrite: true },
            { as: "system" }
          );
        });
        await isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await t.nextly.update({
          collection: HELD,
          id,
          overrideAccess: true,
          data: { title: "published", status: "published", _overwrite: true },
        } as never);
        release();
        const outcome = await saving.then(
          () => "saved",
          (error: unknown) => error
        );

        // Published content stays as published: the plugin's save is held as
        // a draft (PostgreSQL), or refused, its transaction rolled back (MySQL).
        const live = (await t.nextly.findByID({
          collection: HELD,
          id,
          overrideAccess: true,
        } as never)) as unknown as Record<string, unknown>;
        expect(live["title"]).toBe("published");
        expect(live["status"]).toBe("published");
        const refused = dialect === "mysql";
        if (refused) {
          expect(outcome).toBeInstanceOf(NextlyError);
          expect((outcome as NextlyError).code).toBe("CONFLICT");
        } else {
          expect(outcome).toBe("saved");
        }
        const draft = (await t.nextly.findByID({
          collection: HELD,
          id,
          overrideAccess: true,
          draft: true,
        } as never)) as unknown as Record<string, unknown>;
        expect(draft["title"]).toBe(refused ? "published" : "the plugin's");
      },
      60_000
    );

    // As the case above, for a language: English is live, the plugin reads the
    // French translation while it is a draft, another writer publishes French,
    // and the plugin saves it naming no status. The language's status is read
    // under the row lock as committed now; on MySQL, opened REPEATABLE READ by
    // name, a plain read there would answer from the transaction's first
    // snapshot, where French is still a draft, and the save would be written
    // over French's published content. Read as committed, French is live, and
    // the save is held as French's draft.
    it.skipIf(dialect === "sqlite")(
      "keeps a language another writer published after the transaction read it as published",
      async () => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${LANGUAGES}/entries?locale=en&fallback-locale=none`,
            { title: "english", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/${LANGUAGES}/entries/${id}`;
        await by.ok(
          by.save(path, "fr", { title: "brouillon", status: "draft" })
        );
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));

        nextTransactionRepeatableRead(t, dialect);
        const saving = ctx.db.transaction(async () => {
          await ctx.services.collections.findEntryById(LANGUAGES, id, {
            as: "system",
            locale: "fr",
          });
          // A read of the stored rows on the transaction itself, so its
          // snapshot is taken here whatever the read above was answered from.
          await t.adapter.transaction((tx: { getDrizzle(): unknown }) =>
            storedEpochRevision(t.adapter, tx)
          );
          opened();
          await gate;
          await ctx.services.collections.updateEntry(
            LANGUAGES,
            id,
            { title: "the plugin's", _overwrite: true },
            { as: "system", locale: "fr" }
          );
        });
        await isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await by.ok(by.publish(path, { locales: ["fr"] }));
        release();
        const outcome = await saving.then(
          () => "saved",
          (error: unknown) => error
        );

        expect((await by.read(path, "fr")).title).toBe("brouillon");
        expect(outcome).toBe("saved");
        expect((await by.read(path, "fr", "&draft=true")).title).toBe(
          "the plugin's"
        );
      },
      60_000
    );

    // A second connection, as above. A published entry holds working draft A;
    // the plugin reads it, another writer saves draft B over it, and the
    // plugin publishes naming only the status. The draft the publish folds into
    // the live row, and then consumes, is read under the row lock as committed
    // now; on MySQL, opened REPEATABLE READ by name, a plain read there would
    // answer from the transaction's first snapshot, fold A and consume B. B is
    // never lost: it is published, or the publish is refused and B stays held.
    it.skipIf(dialect === "sqlite")(
      "publishes the newest working draft when another writer saved one after the transaction read it",
      async () => {
        const { t, ctx } = await boot(dialect);
        const made = (await t.nextly.create({
          collection: HELD,
          overrideAccess: true,
          data: { title: "live", status: "published" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const saveDraft = (title: string) =>
          t.nextly.update({
            collection: HELD,
            id,
            overrideAccess: true,
            data: { title, _overwrite: true },
          } as never);
        await saveDraft("draft A");
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));

        nextTransactionRepeatableRead(t, dialect);
        const publishing = ctx.db.transaction(async () => {
          await ctx.services.collections.findEntryById(HELD, id, {
            as: "system",
          });
          // A read of the stored rows on the transaction itself, so its
          // snapshot is taken here, while A is the working draft.
          await t.adapter.transaction((tx: { getDrizzle(): unknown }) =>
            storedEpochRevision(t.adapter, tx)
          );
          opened();
          await gate;
          await ctx.services.collections.updateEntry(
            HELD,
            id,
            { status: "published", _overwrite: true },
            { as: "system" }
          );
        });
        await isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await saveDraft("draft B");
        release();
        const outcome = await publishing.then(
          () => "published",
          (error: unknown) => error
        );

        const read = async (draft: boolean) =>
          (
            (await t.nextly.findByID({
              collection: HELD,
              id,
              overrideAccess: true,
              ...(draft ? { draft: true } : {}),
            } as never)) as unknown as Record<string, unknown>
          )["title"];
        // Never A published over B.
        expect(await read(false)).not.toBe("draft A");
        if (outcome === "published") {
          expect(await read(false)).toBe("draft B");
        } else {
          expect(outcome).toBeInstanceOf(NextlyError);
          expect(await read(false)).toBe("live");
          expect(await read(true)).toBe("draft B");
        }
      },
      60_000
    );

    /**
     * Opens the plugin's transaction on MySQL at REPEATABLE READ by name, reads
     * the entry there and takes the transaction's snapshot with a read of its
     * own, then waits at the gate before `then` runs: what another writer
     * commits meanwhile is after the snapshot.
     */
    function afterTheSnapshot<T>(
      t: TestNextly,
      ctx: PluginContext,
      read: () => Promise<unknown>,
      then: () => Promise<T>
    ): { isOpen: Promise<void>; release: () => void; done: Promise<T> } {
      let opened!: () => void;
      const isOpen = new Promise<void>(resolve => (opened = resolve));
      let release!: () => void;
      const gate = new Promise<void>(resolve => (release = resolve));
      nextTransactionRepeatableRead(t, dialect);
      const done = ctx.db.transaction(async () => {
        await read();
        await t.adapter.transaction((tx: { getDrizzle(): unknown }) =>
          storedEpochRevision(t.adapter, tx)
        );
        opened();
        await gate;
        return then();
      });
      return { isOpen, release, done };
    }

    // The document an update replaced is read under its row lock as committed
    // now: its event's `previous` (and so its diff, and a restore's undo point)
    // is the French text another writer saved after the transaction's first
    // read, not the older one in its snapshot.
    it.skipIf(dialect === "sqlite")(
      "tells an update the text it replaced when another writer saved it after the transaction read it",
      async () => {
        const { t, ctx } = await boot(dialect);
        // Every write's event recorded, whether or not an endpoint listens.
        setWebhookAuditEnabled(true);
        onTeardown(() => setWebhookAuditEnabled(false));
        const by = await documentRequests(t);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${TEXTS}/entries?locale=en&fallback-locale=none`,
            { title: "english" }
          )
        );
        const id = String(created.id);
        const path = `collections/${TEXTS}/entries/${id}`;
        await by.ok(by.save(path, "fr", { title: "A" }));
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(TEXTS, id, {
              as: "system",
              locale: "fr",
            }),
          () =>
            ctx.services.collections.updateEntry(
              TEXTS,
              id,
              { title: "C", _overwrite: true },
              { as: "system", locale: "fr" }
            )
        );
        await run.isOpen;
        await by.ok(by.save(path, "fr", { title: "B" }));
        run.release();
        await run.done;

        const events = await t.adapter.select<{
          type: string;
          payload: unknown;
        }>("nextly_events");
        const replacedBy = events
          .filter(event => event.type === "entry.updated")
          .map(
            event =>
              (typeof event.payload === "string"
                ? JSON.parse(event.payload)
                : event.payload) as {
                resource?: { id?: string };
                data?: { title?: unknown };
                previous?: { title?: unknown } | null;
              }
          )
          .filter(
            envelope =>
              envelope.resource?.id === id && envelope.data?.title === "C"
          )
          .map(envelope => envelope.previous?.title);
        expect(replacedBy).toEqual(["B"]);
      },
      60_000
    );

    // A published entry holds working draft A; the plugin reads it, another writer saves draft B
    // over it, changing the summary, and the plugin then saves the title naming no status. The
    // draft a held save accumulates onto, and the row it rewrites, are read under the row lock as
    // committed now; on MySQL, opened REPEATABLE READ by name, a plain read there would answer
    // from the transaction's first snapshot: the title would be laid over A, writing A's summary
    // back over B's, and the rewritten row would take the revision B already holds.
    it.skipIf(dialect === "sqlite")(
      "accumulates a held save onto the working draft another writer saved after the transaction read it",
      async () => {
        const { t, ctx } = await boot(dialect);
        const made = (await t.nextly.create({
          collection: HELD,
          overrideAccess: true,
          data: { title: "live", summary: "live", status: "published" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const saveDraft = (data: Record<string, unknown>) =>
          t.nextly.update({
            collection: HELD,
            id,
            overrideAccess: true,
            data: { ...data, _overwrite: true },
          } as never);
        const ref = {
          scopeKind: "collection" as const,
          scopeSlug: HELD,
          entryId: id,
        };
        const revision = async () => {
          const drafts = await new VersionsRepository(
            t.adapter as unknown as VersionsDbApi
          ).findWorkingDraftIdentities(ref);
          expect(drafts).toHaveLength(1);
          return Number(drafts[0]?.revision);
        };
        await saveDraft({ title: "title A", summary: "summary A" });
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(HELD, id, { as: "system" }),
          () =>
            ctx.services.collections.updateEntry(
              HELD,
              id,
              { title: "the plugin's", _overwrite: true },
              { as: "system" }
            )
        );
        await run.isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await saveDraft({ summary: "summary B" });
        const revisionOfB = await revision();
        run.release();
        await run.done;

        const read = async (draft: boolean) =>
          (await t.nextly.findByID({
            collection: HELD,
            id,
            overrideAccess: true,
            ...(draft ? { draft: true } : {}),
          } as never)) as unknown as Record<string, unknown>;
        const held = await read(true);
        // B's summary stands beside the plugin's title.
        expect(held["summary"]).toBe("summary B");
        expect(held["title"]).toBe("the plugin's");
        // The rewrite advanced the revision B left.
        expect(await revision()).toBe(revisionOfB + 1);
        const live = await read(false);
        expect([live["title"], live["summary"]]).toEqual(["live", "live"]);
      },
      60_000
    );

    // A published entry with no working draft; the plugin reads it, another writer publishes a new
    // summary, and the plugin then saves the title naming no status. A first held save builds its
    // draft on the live document, read under the row lock as committed now; on MySQL, opened
    // REPEATABLE READ by name, a plain read there would answer from the transaction's first
    // snapshot, and the draft would hold the older summary, which its publish would put back.
    it.skipIf(dialect === "sqlite")(
      "builds a first held save on what another writer published after the transaction read it",
      async () => {
        const { t, ctx } = await boot(dialect);
        const made = (await t.nextly.create({
          collection: HELD,
          overrideAccess: true,
          data: { title: "live", summary: "summary 0", status: "published" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const write = (data: Record<string, unknown>) =>
          t.nextly.update({
            collection: HELD,
            id,
            overrideAccess: true,
            data: { ...data, _overwrite: true },
          } as never);
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(HELD, id, { as: "system" }),
          () =>
            ctx.services.collections.updateEntry(
              HELD,
              id,
              { title: "the plugin's", _overwrite: true },
              { as: "system" }
            )
        );
        await run.isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await write({ summary: "summary 1", status: "published" });
        run.release();
        await run.done;

        const read = async (draft: boolean) =>
          (await t.nextly.findByID({
            collection: HELD,
            id,
            overrideAccess: true,
            ...(draft ? { draft: true } : {}),
          } as never)) as unknown as Record<string, unknown>;
        const held = await read(true);
        expect([held["title"], held["summary"]]).toEqual([
          "the plugin's",
          "summary 1",
        ]);
        // Its publish keeps the summary another writer published.
        await write({ status: "published" });
        const live = await read(false);
        expect([live["title"], live["summary"]]).toEqual([
          "the plugin's",
          "summary 1",
        ]);
      },
      60_000
    );

    // Tables laid out as before per-language storage, where each language's held change carries
    // the shared values too. A published entry; the plugin reads it, another writer starts a held
    // change of the shared value, and the plugin publishes naming only the status. A held change's
    // shared value is judged against the base it began from, read under the row lock as committed
    // now, as the change itself is; on MySQL, opened REPEATABLE READ by name, a plain read there
    // would answer from the transaction's first snapshot, where the change has no base, and the
    // shared edit would be refused as behind the live value though nothing has gone live since.
    it.skipIf(dialect === "sqlite")(
      "publishes a shared value another writer's held change set after the transaction read it",
      async () => {
        setPerLanguageStorage(false);
        onTeardown(() => _resetPerLanguageStorage());
        const { t, ctx } = await boot(dialect);
        const made = (await t.nextly.create({
          collection: SHARED,
          locale: "en",
          overrideAccess: true,
          data: { title: "english", tagline: "shared 0", status: "published" },
        } as never)) as unknown as { item: { id: string | number } };
        const id = String(made.item.id);
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(SHARED, id, {
              as: "system",
              locale: "en",
            }),
          () =>
            ctx.services.collections.updateEntry(
              SHARED,
              id,
              { status: "published", _overwrite: true },
              { as: "system", locale: "en" }
            )
        );
        await run.isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await t.nextly.update({
          collection: SHARED,
          id,
          locale: "en",
          overrideAccess: true,
          data: { tagline: "shared 1", _overwrite: true },
        } as never);
        run.release();
        const outcome = await run.done.then(
          () => "published",
          (error: unknown) => error
        );

        const live = (await t.nextly.findByID({
          collection: SHARED,
          id,
          locale: "en",
          overrideAccess: true,
        } as never)) as unknown as Record<string, unknown>;
        expect(live["tagline"]).toBe("shared 1");
        expect(outcome).toBe("published");
      },
      60_000
    );

    // English and French are drafts; a caller holds every language's version, the plugin reads the
    // entry, another writer edits the French translation alone, and the plugin publishes every
    // language at the version the caller holds. Each language's version is judged under the row
    // lock as committed now, so the French edit leaves it out of date and nothing goes live. On
    // MySQL, opened REPEATABLE READ by name, a plain read there would answer from the transaction's
    // first snapshot, where French is still as the caller saw it.
    it.skipIf(dialect === "sqlite")(
      "refuses a publish of every language at a version another writer's translation edit left behind",
      async () => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${LANGUAGES}/entries?locale=en&fallback-locale=none`,
            { title: "english", status: "draft" }
          )
        );
        const id = String(created.id);
        const path = `collections/${LANGUAGES}/entries/${id}`;
        await by.ok(by.save(path, "fr", { title: "un", status: "draft" }));
        const version = (
          (await t.nextly.findByID({
            collection: LANGUAGES,
            id,
            locale: "*",
            overrideAccess: true,
            status: "all",
          } as never)) as unknown as Record<string, unknown>
        )[DOCUMENT_VERSION_KEY];
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(LANGUAGES, id, {
              as: "system",
              locale: "fr",
            }),
          () =>
            (
              t.getService("collectionsHandler") as unknown as {
                publishAllLocales(p: Record<string, unknown>): Promise<unknown>;
              }
            ).publishAllLocales({
              collectionName: LANGUAGES,
              entryId: id,
              overrideAccess: true,
              data: { [DOCUMENT_VERSION_KEY]: version },
            })
        );
        await run.isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await by.ok(by.save(path, "fr", { title: "deux" }));
        run.release();
        // Answered as a refusal, or thrown with the plugin's transaction rolled back.
        const refusal = (await run.done.then(
          answer => answer,
          (error: unknown) => error
        )) as { success?: boolean; statusCode?: number };

        expect(await partStates(t, dialect, id)).toEqual({
          shared: "draft",
          en: "draft",
          fr: "draft",
        });
        expect(refusal.success).not.toBe(true);
        expect(refusal.statusCode, JSON.stringify(refusal)).toBe(409);
      },
      60_000
    );

    // English is live and French a draft; a caller holds French's version, the plugin reads the
    // entry, another writer edits the French translation, and the plugin saves French at that
    // version, with a change to the live shared value, which holds the save. A held save's language
    // is judged again under the row lock as committed now: the French edit left the version out of
    // date, so the save is refused rather than held, to put its French back over the edit at the
    // next publish. On MySQL, opened REPEATABLE READ by name, a plain read there would answer from
    // the transaction's first snapshot, where French is still as the caller saw it.
    it.skipIf(dialect === "sqlite")(
      "refuses a held save at a version another writer's edit of its language left behind",
      async () => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${SHARED}/entries?locale=en&fallback-locale=none`,
            { title: "english", tagline: "shared 0", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/${SHARED}/entries/${id}`;
        await by.ok(by.save(path, "fr", { title: "un", status: "draft" }));
        const version = (
          (await t.nextly.findByID({
            collection: SHARED,
            id,
            locale: "fr",
            overrideAccess: true,
            status: "all",
          } as never)) as unknown as Record<string, unknown>
        )[DOCUMENT_VERSION_KEY];
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(SHARED, id, {
              as: "system",
              locale: "fr",
            }),
          () =>
            ctx.services.collections.updateEntry(
              SHARED,
              id,
              {
                title: "the plugin's",
                tagline: "shared 1",
                [DOCUMENT_VERSION_KEY]: version,
              },
              { as: "system", locale: "fr" }
            )
        );
        await run.isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await by.ok(by.save(path, "fr", { title: "deux" }));
        run.release();
        const outcome = await run.done.then(
          () => "saved",
          (error: unknown) => (NextlyError.is(error) ? error.code : error)
        );

        expect(outcome).toBe("STALE_VERSION");
        const french = (await t.nextly.findByID({
          collection: SHARED,
          id,
          locale: "fr",
          overrideAccess: true,
          draft: true,
        } as never)) as unknown as Record<string, unknown>;
        expect([french["title"], french["tagline"]]).toEqual([
          "deux",
          "shared 0",
        ]);
      },
      60_000
    );

    // A publish of every language promotes each language's held change, read
    // under the row lock as committed now: the newer one another writer saved
    // after the transaction read is published, never consumed unpublished.
    it.skipIf(dialect === "sqlite")(
      "publishes the newest held change of every language when another writer saved one after the transaction read it",
      async () => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${LANGUAGES}/entries?locale=en&fallback-locale=none`,
            { title: "english", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/${LANGUAGES}/entries/${id}`;
        await by.ok(by.save(path, "fr", { title: "un", status: "draft" }));
        await by.ok(by.publish(path, { locales: ["fr"] }));
        await by.ok(by.save(path, "fr", { title: "draft A" }));
        const handler = t.getService("collectionsHandler") as unknown as {
          publishAllLocales(p: Record<string, unknown>): Promise<{
            success: boolean;
          }>;
        };
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(LANGUAGES, id, {
              as: "system",
              locale: "fr",
            }),
          () =>
            handler.publishAllLocales({
              collectionName: LANGUAGES,
              entryId: id,
              overrideAccess: true,
              data: { _overwrite: true },
            })
        );
        await run.isOpen;
        await by.ok(by.save(path, "fr", { title: "draft B" }));
        run.release();
        const outcome = await run.done.then(
          answer => (answer.success ? "published" : "refused"),
          () => "refused"
        );

        const live = (await by.read(path, "fr")).title;
        // Never A published, and never B lost.
        expect(live).not.toBe("draft A");
        if (outcome === "published") {
          expect(live).toBe("draft B");
        } else {
          expect((await by.read(path, "fr", "&draft=true")).title).toBe(
            "draft B"
          );
        }
      },
      60_000
    );

    // English and the shared part are live, French is a draft when the plugin reads, and another
    // writer publishes French before the plugin takes the shared part down with English. Taking the
    // shared part down while a language not chosen stays live is refused, judged under the row
    // lock on each language's status as committed now; on MySQL, opened REPEATABLE READ by name, a
    // plain read there would answer from the transaction's first snapshot, where French is still a
    // draft, and the shared part would go down beneath published French.
    it.skipIf(dialect === "sqlite")(
      "keeps the shared part live under a language another writer published after the transaction read it",
      async () => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${LANGUAGES}/entries?locale=en&fallback-locale=none`,
            { title: "english", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/${LANGUAGES}/entries/${id}`;
        await by.ok(
          by.save(path, "fr", { title: "français", status: "draft" })
        );
        const handler = t.getService("collectionsHandler") as unknown as {
          unpublishAllLocales(p: Record<string, unknown>): Promise<{
            success: boolean;
            statusCode?: number;
            message?: string;
          }>;
        };
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(LANGUAGES, id, {
              as: "system",
              locale: "fr",
            }),
          () =>
            handler.unpublishAllLocales({
              collectionName: LANGUAGES,
              entryId: id,
              overrideAccess: true,
              data: { _overwrite: true },
              parts: { locales: new Set(["en"]), shared: true },
            })
        );
        await run.isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await by.ok(by.publish(path, { locales: ["fr"] }));
        run.release();
        // Answered as a refusal, or thrown with the plugin's transaction rolled back.
        const refusal = (await run.done.then(
          answer => answer,
          (error: unknown) => error
        )) as { success?: boolean; statusCode?: number; message?: string };

        // Nothing went down, and the refusal names French.
        expect(await partStates(t, dialect, id)).toEqual({
          shared: "published",
          en: "published",
          fr: "published",
        });
        expect(refusal.success).not.toBe(true);
        expect(refusal.statusCode).toBe(409);
        expect(refusal.message).toContain("fr");
      },
      60_000
    );

    // English is live, or a draft, with no French row; the plugin reads the entry, another writer
    // starts its French translation, and the plugin publishes every language. The languages a
    // publish puts live are asked about before the transaction and read again under the row lock
    // as committed now: one the rule was not asked about refuses the publish, so nothing goes
    // live. On MySQL, opened REPEATABLE READ by name, a plain read there would answer from the
    // transaction's first snapshot, where there is no French, and French would go live without its
    // rule being asked. Through the publish of every language, and through a save to every
    // language that publishes. On PostgreSQL (READ COMMITTED) the publish finds French before it
    // asks: the person's rule refuses it, and a trusted publish takes it live with the others.
    describe.each([
      {
        through: "a publish of every language",
        english: "published",
        whereFrenchIsSeen: { fr: "published", refused: undefined },
        // Trusted: no rule is asked, and a language added since still refuses the publish.
        publish: (t: TestNextly, id: string) =>
          (
            t.getService("collectionsHandler") as unknown as {
              publishAllLocales(p: Record<string, unknown>): Promise<unknown>;
            }
          ).publishAllLocales({
            collectionName: RULED,
            entryId: id,
            overrideAccess: true,
            data: { _overwrite: true },
          }),
      },
      {
        through: "a save to every language that publishes",
        english: "draft",
        whereFrenchIsSeen: { fr: "draft", refused: 403 },
        // For the person whose rule allows English alone, through the Direct API called inside
        // the plugin's transaction: the plugin's own services name one language a save.
        publish: (t: TestNextly, id: string, person: string) =>
          t.nextly.update({
            collection: RULED,
            id,
            locale: "*",
            overrideAccess: false,
            user: { id: person, email: `${person}@example.test`, roles: [] },
            data: { status: "published", _overwrite: true },
          } as never),
      },
    ])("through $through", ({ english, whereFrenchIsSeen, publish }) => {
      it.skipIf(dialect === "sqlite")(
        "never puts live unasked a language another writer added after the transaction read it",
        async () => {
          const { t, ctx } = await boot(dialect);
          const by = await documentRequests(t);
          const person = await userWhoMay(t, "ptr-publisher", "publish", [
            RULED,
          ]);
          await grantTo(t, person, "update", [RULED]);
          await grantTo(t, person, "read", [RULED]);
          const created = await by.ok(
            by.send(
              "POST",
              `collections/${RULED}/entries?locale=en&fallback-locale=none`,
              { title: "english", status: english }
            )
          );
          const id = String(created.id);
          const path = `collections/${RULED}/entries/${id}`;
          const run = afterTheSnapshot(
            t,
            ctx,
            () =>
              ctx.services.collections.findEntryById(RULED, id, {
                as: "system",
              }),
            () => publish(t, id, person)
          );
          await run.isOpen;
          // Outside the plugin's transaction: another connection, committed.
          await by.ok(
            by.save(path, "fr", { title: "français", status: "draft" })
          );
          run.release();
          // Answered as a refusal, or thrown with the plugin's transaction rolled back.
          const refusal = (await run.done.then(
            answer => answer,
            (error: unknown) => error
          )) as { success?: boolean; statusCode?: number };

          // Refused, French stays a draft and nothing else moved.
          const { fr, refused } =
            dialect === "mysql"
              ? { fr: "draft", refused: 409 }
              : whereFrenchIsSeen;
          expect(await partStates(t, dialect, id, RULED)).toEqual({
            shared: english,
            en: english,
            fr,
          });
          if (refused === undefined) return;
          expect(refusal.success).not.toBe(true);
          expect(refusal.statusCode, JSON.stringify(refusal)).toBe(refused);
        },
        60_000
      );
    });

    // A delete is asked in each language the entry holds, and those are read
    // again under its row lock as committed now: a translation another writer
    // added after the transaction read is asked about, or the delete refused,
    // never removed unasked.
    it.skipIf(dialect === "sqlite")(
      "asks a delete about a language another writer added after the transaction read it, or refuses it",
      async () => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        const person = await userWhoMay(t, "ptr-deleter", "delete", [DELETES]);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${DELETES}/entries?locale=en&fallback-locale=none`,
            { title: "english" }
          )
        );
        const id = String(created.id);
        const path = `collections/${DELETES}/entries/${id}`;
        deleteAsked.length = 0;
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(DELETES, id, {
              as: "system",
            }),
          () =>
            ctx.services.collections.deleteEntry(DELETES, id, {
              as: "user",
              user: { id: person } as never,
            })
        );
        await run.isOpen;
        await by.ok(by.save(path, "fr", { title: "français" }));
        run.release();
        const outcome = await run.done.then(
          () => "deleted",
          (error: unknown) => error
        );

        if (outcome === "deleted") {
          expect(deleteAsked).toContain("fr");
        } else {
          expect(outcome).toBeInstanceOf(NextlyError);
          expect((await by.read(path, "fr")).title).toBe("français");
        }
      },
      60_000
    );

    // The status a language moves from is the one committed now, read under the row lock: a
    // language another writer took down after the transaction's first read, and the plugin
    // publishes again, records its publish. Judged on the snapshot, it would read as published
    // before and after, and webhooks would never hear of it.
    it.skipIf(dialect === "sqlite")(
      "records the publish of a language another writer took down after the transaction read it",
      async () => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${LANGUAGES}/entries?locale=en&fallback-locale=none`,
            { title: "english", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/${LANGUAGES}/entries/${id}`;
        await by.ok(
          by.save(path, "fr", { title: "français", status: "published" })
        );
        // Every write's event recorded from here, whether or not an endpoint listens.
        setWebhookAuditEnabled(true);
        onTeardown(() => setWebhookAuditEnabled(false));
        /** The entry's publishes recorded so far. */
        const publishes = async (): Promise<number> => {
          const events = await t.adapter.select<{
            type: string;
            payload: unknown;
          }>("nextly_events");
          return events.filter(event => {
            const envelope = (
              typeof event.payload === "string"
                ? JSON.parse(event.payload)
                : event.payload
            ) as { resource?: { id?: string } };
            return (
              event.type === "entry.published" && envelope.resource?.id === id
            );
          }).length;
        };
        const before = await publishes();
        const run = afterTheSnapshot(
          t,
          ctx,
          () =>
            ctx.services.collections.findEntryById(LANGUAGES, id, {
              as: "system",
              locale: "fr",
            }),
          () =>
            ctx.services.collections.updateEntry(
              LANGUAGES,
              id,
              { title: "français", status: "published", _overwrite: true },
              { as: "system", locale: "fr" }
            )
        );
        await run.isOpen;
        await by.ok(by.save(path, "fr", { status: "draft" }));
        expect((await partStates(t, dialect, id)).fr).toBe("draft");
        run.release();
        await run.done;

        expect((await partStates(t, dialect, id)).fr).toBe("published");
        expect(await publishes()).toBe(before + 1);
      },
      60_000
    );

    // SQLite has one connection, which the plugin's transaction holds: the
    // other writer would wait for it, so the case needs a second connection.
    it.skipIf(dialect === "sqlite")(
      "still refuses a save as stale where another writer committed since the transaction read",
      async () => {
        const { t, ctx } = await boot(dialect);
        const id = await noteOf(t, "before");
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));

        // The plugin reads the note, and saves it at the version it read
        // once the other writer has committed.
        const saving = ctx.db
          .transaction(async () => {
            const read = (await ctx.services.collections.findEntryById(
              NOTES,
              id,
              { as: "system" }
            )) as Record<string, unknown>;
            opened();
            await gate;
            return ctx.services.collections.updateEntry(
              NOTES,
              id,
              {
                title: "mine",
                [DOCUMENT_VERSION_KEY]: read[DOCUMENT_VERSION_KEY],
              },
              { as: "system" }
            );
          })
          .then(
            () => "saved",
            (error: unknown) => (NextlyError.is(error) ? error.code : error)
          );
        await isOpen;
        // Outside the plugin's transaction: another connection, committed.
        await t.nextly.update({
          collection: NOTES,
          id,
          overrideAccess: true,
          data: { title: "other", _overwrite: true },
        } as never);
        release();

        expect(await saving).toBe("STALE_VERSION");
        expect(await storedTitle(t, id)).toBe("other");
      },
      60_000
    );
  }
);
