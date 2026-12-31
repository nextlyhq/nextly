/**
 * A production start reads its start-up state once and serves later requests
 * from it, on every configured dialect:
 *
 * - **Per-language readiness.** Whether each translated entity's per-language
 *   table exists is answered from one listing of the database's tables at
 *   start, and remembered: no request asks about a per-language table by
 *   name. While one is missing, the tables are listed again on a request, once
 *   for every missing one and at most once per read of the stored schema
 *   version, so a table made by another process is taken up without a restart,
 *   within the five seconds a running server has to take up a schema change,
 *   whether or not the version moved. Once none is missing, none is listed.
 * - **Registry rows.** The collection, Single and field-group registries are
 *   read at start, and ten requests after it read none of them.
 * - **Plugin settings.** A plugin's stored settings are read at start, not on
 *   ten reads after it, and again only once they have been saved.
 *
 * Each case migrates a database of its own as a deployment leaves it (the
 * harness's development start), removes one translated collection's
 * per-language table, the state a deployment is in between a release that
 * made the collection translated and the migration that makes its table, then
 * starts Nextly in production through `getNextly`. Every statement the driver
 * is handed is recorded (`record-statements`) and marked with whether a start
 * was in flight, from before the start until the requests are done.
 */

// Set before anything reads it (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import {
  recordStatements,
  type StatementRecorder,
} from "../../__tests__/helpers/record-statements";
import {
  defineCollection,
  defineConfig,
  defineSingle,
  text,
} from "../../config";
import { createAdapter } from "../../database/factory";
import { TIMESTAMP_REPAIR_META_KEY } from "../../database/repair-sqlite-timestamps";
import { schemaVersionStoreSql } from "../../domains/schema/schema-version";
import { shutdownServices } from "../../di/register";
import { getService } from "../../di/service-access";
import { cachedCompanionReadiness } from "../../domains/i18n/runtime/companion-readiness";
import { SchemaEventsRepository } from "../../domains/schema/events/schema-events-repository";
import { MetaService } from "../../domains/meta/services/meta-service";
import { recordPluginLifecycle } from "../../domains/schema/ownership/plugin-lifecycle-state";
import { getNextly, shutdownNextly, startSettled } from "../../init";
import { reloadDynamicTables } from "../reload-dynamic-tables";
import { definePlugin } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";
import { sanitizeConfig } from "../../shared/types/config";
import { startInFlight } from "../start-in-flight";

/** A translated collection whose per-language table is removed before the start. */
const MISSING = "prso_posts";
/** A translated collection whose per-language table is kept. */
const KEPT = "prso_pages";
const companionOf = (slug: string): string => `dc_${slug}_locales`;
/** A collection's main table, as the registry names it. */
const mainOf = (slug: string): string => `dc_${slug}`;

const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };

function collections() {
  return [
    defineCollection({
      slug: MISSING,
      localized: true,
      fields: [text({ name: "title", localized: true })],
    }),
    defineCollection({
      slug: KEPT,
      localized: true,
      fields: [text({ name: "title", localized: true })],
    }),
  ];
}

function singles() {
  return [
    defineSingle({
      slug: "prso_banner",
      fields: [text({ name: "heading" })],
    }),
  ];
}

/** What a plugin's `ctx.settings` offers the plugin. */
interface CapturedSettings {
  get(): Promise<{ port: number }>;
  set(patch: { port: number }): Promise<unknown>;
}

/** The fixture plugin's settings, as its `init` was handed them. */
let captured: CapturedSettings | undefined;

const SETTINGS_PLUGIN = definePlugin({
  name: "@test/prso-settings",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    settings: z.object({ port: z.number().default(443) }),
  },
  init(ctx) {
    captured = ctx.settings as never;
  },
});

/** A statement reading stored plugin settings' values. */
const READS_SETTINGS =
  /\bselect\b[\s\S]*\bvalue\b[\s\S]*\bfrom\s+["`]?nextly_plugin_settings["`]?(?!\w)/i;

/** A statement naming one table of the catalogue, as a check that it exists does. */
const NAMES_ONE_TABLE = /\b(table_)?name\s*(=|in\b|like\b)/i;

/**
 * A statement listing every table of the database, as `listTables` sends it:
 * the catalogue, with no table named, unlike a check that one table exists.
 */
const listsTables = (text: string): boolean =>
  /\bfrom\s+(information_schema\.tables|sqlite_master)\b[\s\S]*(base table|type\s*=\s*'table')/i.test(
    text
  ) && !NAMES_ONE_TABLE.test(text);

/**
 * The statement a start's catalogue is read with, and the listing for missing
 * per-language tables after it: every relation, each with its kind.
 */
const readsCatalogue = (text: string): boolean =>
  /\b(table_type as kind|name, type)\b[\s\S]*\bfrom\s+(information_schema\.tables|sqlite_master)\b/i.test(
    text
  ) && !NAMES_ONE_TABLE.test(text);

/** How often the tables may be listed again while one is missing. */
const LISTED_EVERY_MS = 2_000;

/**
 * A statement asking about one table by name: selecting nothing from it, or
 * a catalogue read of it (whether it exists, its columns, its keys), with the
 * name in the statement or its values.
 */
const asksAbout = (
  table: string,
  call: { text: string; values: readonly unknown[] }
): boolean =>
  new RegExp(`\\bfrom\\s+["\`]?${table}["\`]?\\s+limit\\s+0\\b`, "i").test(
    call.text
  ) ||
  (/\b(information_schema\.\w+|sqlite_master|pragma_\w+|pg_catalog\.\w+|pg_\w+)\b/i.test(
    call.text
  ) &&
    (call.text.includes(`'${table}'`) || call.values.includes(table)));

/** A statement reading a registry: collections, Singles or field groups. */
const READS_REGISTRY =
  /\bfrom\s+["`]?(dynamic_collections|dynamic_singles|dynamic_components|dynamic_field_groups)["`]?(?!\w)/i;

/**
 * A statement of the one-time SQLite timestamp repair a database's first
 * production start makes (`repairSqliteTimestampsOnce`): it looks for a
 * timestamp stored as text.
 */
const REPAIR_SCAN = /\btypeof\(\s*["`]?\w+["`]?\s*\)\s*=\s*'text'/i;

/**
 * A statement of the SQLite repair of registry timestamps stored in
 * milliseconds (`repairSqliteRegistryTimestamps`): it compares a timestamp
 * with the line above which a stored value is milliseconds.
 */
const REPAIR_SCAN_MS = /\b(created_at|updated_at)["`]?\s*>\s*100000000000\b/i;

/** A database of the test's own, and how to remove it. */
interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

async function ownDatabase(dialect: TestDialect): Promise<OwnDatabase> {
  if (dialect === "sqlite") {
    const dir = mkdtempSync(join(tmpdir(), "nextly-prso-"));
    return {
      url: `file:${join(dir, "site.db")}`,
      drop: async () => rmSync(dir, { recursive: true, force: true }),
    };
  }
  return createScratchDatabase(dialect, "nextly_prso");
}

describe.each(getConfiguredTestDialects())(
  "a production start reads its start-up state once (%s)",
  dialect => {
    let own: OwnDatabase | undefined;
    let probe: DrizzleAdapter | undefined;
    let recorder: StatementRecorder | undefined;

    const adapterFor = (url: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    afterEach(async () => {
      recorder?.uninstall();
      recorder = undefined;
      await shutdownNextly();
      await shutdownServices();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await probe?.disconnect().catch(() => undefined);
      probe = undefined;
      await own?.drop();
      own = undefined;
    });

    const quoted = (table: string): string =>
      dialect === "mysql" ? `\`${table}\`` : `"${table}"`;
    /** Where `MISSING`'s per-language table is kept while it is held aside. */
    const HELD = `${companionOf(MISSING)}_held`;

    /**
     * A database migrated for the configuration, with `MISSING`'s
     * per-language table removed, or held aside under another name where
     * `holdAside` says, and the environment pointed at it.
     */
    async function deployed({
      holdAside = false,
    }: { holdAside?: boolean } = {}): Promise<string> {
      own = await ownDatabase(dialect);
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", own.url);
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      const setup = await adapterFor(own.url);
      const t = await createTestNextly({
        adapter: setup as never,
        localization: LOCALIZATION,
        collections: collections(),
        singles: singles(),
        plugins: [SETTINGS_PLUGIN],
      });
      const post = await t.nextly.create({
        collection: MISSING,
        data: { title: "Harbour" },
      });
      // Its Spanish title, which only its per-language table holds.
      await t.nextly.update({
        collection: MISSING,
        id: String(post.item.id),
        // Its first Spanish value, which has no version of its own to name.
        data: { title: "Puerto", _overwrite: true },
        locale: "es",
      });
      await t.nextly.create({ collection: KEPT, data: { title: "About" } });
      // The Single's document made, as a site's first read of it makes it, so
      // the reads measured below only read: a first read creates the document
      // on a write transaction, a write once per database, not a registry read.
      await t.nextly.findSingle({ slug: "prso_banner", overrideAccess: true });
      await setup.executeQuery(
        holdAside
          ? `ALTER TABLE ${quoted(companionOf(MISSING))} RENAME TO ${quoted(HELD)}`
          : `DROP TABLE IF EXISTS ${quoted(companionOf(MISSING))}`
      );
      // Recorded installed, as `nextly plugins install` leaves it, so a
      // production start does not refuse it.
      await recordPluginLifecycle(
        new SchemaEventsRepository(setup.getDrizzle(), dialect),
        SETTINGS_PLUGIN.name,
        { state: "installed" }
      );
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
      // Started once in production, as a deployment's first start leaves it:
      // the one-time repairs a first start makes (SQLite's stored timestamps,
      // `repairSqliteTimestampsOnce`) are behind it, so the start each case
      // measures is any later one.
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      await getNextly({ config: configured() });
      await startSettled();
      await shutdownNextly();
      await shutdownServices();
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      captured = undefined;
      return own.url;
    }

    /** The site's configuration, as its `nextly.config.ts` declares it. */
    const configured = () =>
      sanitizeConfig(
        defineConfig({
          localization: LOCALIZATION,
          collections: collections(),
          singles: singles(),
          plugins: [SETTINGS_PLUGIN],
        })
      ) as never;

    /** A production start through `getNextly`, every statement recorded. */
    async function productionStart(url: string) {
      probe = await adapterFor(url);
      recorder = await recordStatements(probe, dialect, {
        context: () => startInFlight() !== null,
      });
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      const nextly = await getNextly({ config: configured() });
      await startSettled();
      return nextly;
    }

    /** Ten reads a site's pages make, in both languages, of each kind of entity. */
    async function tenRequests(
      nextly: Awaited<ReturnType<typeof productionStart>>
    ): Promise<void> {
      for (let round = 0; round < 2; round++) {
        for (const locale of ["en", "es"] as const) {
          await nextly.find({
            collection: MISSING,
            locale,
            overrideAccess: true,
          });
          await nextly.find({ collection: KEPT, locale, overrideAccess: true });
        }
        await nextly.findSingle({ slug: "prso_banner", overrideAccess: true });
      }
    }

    const texts = (filter: (call: { context?: unknown }) => boolean) =>
      (recorder?.calls ?? []).filter(filter).map(call => call.text);

    it("lists the tables once at the start, then at most once an interval while one is missing, and asks about none by name", async () => {
      const nextly = await productionStart(await deployed());
      const started = performance.now();
      await tenRequests(nextly);
      const elapsed = performance.now() - started;

      const calls = recorder!.calls;
      // What the readiness is answered from: the start's one reading of the
      // catalogue, then the listings for what is missing.
      const readings = (atStart: boolean) =>
        calls.filter(
          call =>
            (call.context === true) === atStart && readsCatalogue(call.text)
        ).length;
      expect(readings(true)).toBe(1);
      expect(readings(false)).toBeLessThanOrEqual(
        Math.floor(elapsed / LISTED_EVERY_MS) + 1
      );
      // And the catalogue listed whole at most once by anything else.
      expect(
        calls.map(call => call.text).filter(text => listsTables(text)).length
      ).toBeLessThanOrEqual(1);
      // No per-language table asked about by name, at the start or after.
      for (const table of [companionOf(MISSING), companionOf(KEPT)]) {
        expect(
          calls.filter(call => asksAbout(table, call)).map(call => call.text)
        ).toEqual([]);
      }
      // The missing one's main table read for its columns once, on the first
      // request in Spanish, and not again: whether its values can still live
      // there is remembered once known, where it was read again on every
      // request. One read of a table's shape is a statement for each thing it
      // reads (its columns, its keys), so no statement of it is sent twice;
      // and the control, that this recorder sees that read at all.
      const mainTableReads = calls
        .filter(call => asksAbout(mainOf(MISSING), call))
        .map(call => JSON.stringify([call.text, call.values]));
      expect(mainTableReads).not.toEqual([]);
      expect(new Set(mainTableReads).size).toBe(mainTableReads.length);
    }, 180_000);

    it("reads the registries at the start, and none of them once it has finished, through the work it leaves and ten requests", async () => {
      const nextly = await productionStart(await deployed());
      await tenRequests(nextly);

      // The control: the start itself read them.
      expect(
        texts(call => call.context === true).filter(text =>
          READS_REGISTRY.test(text)
        )
      ).not.toEqual([]);
      // The start measured is a later one: the one-time repair a first start
      // makes is behind it, recorded as done, and this start scans nothing
      // for it, so the reads it made are not this start's to count.
      expect(texts(() => true).filter(text => REPAIR_SCAN.test(text))).toEqual(
        []
      );
      if (dialect === "sqlite") {
        const marker = await new MetaService(probe!, consoleLogger).getEntry(
          TIMESTAMP_REPAIR_META_KEY
        );
        expect(marker.present).toBe(true);
        expect(marker.present ? marker.value : undefined).toMatchObject({
          registries: true,
        });
      }
      // Nothing after it did, the work the start leaves running included.
      expect(
        texts(call => call.context === false).filter(text =>
          READS_REGISTRY.test(text)
        )
      ).toEqual([]);
    }, 180_000);

    it("reads a plugin's stored settings at the start, not on ten reads after it, and again only once they are saved", async () => {
      await productionStart(await deployed());
      expect(captured).toBeDefined();
      // The control: the start read them.
      expect(
        texts(call => call.context === true).filter(text =>
          READS_SETTINGS.test(text)
        )
      ).not.toEqual([]);

      const afterStart = recorder!.calls.length;
      for (let read = 0; read < 10; read++) {
        expect((await captured!.get()).port).toBe(443);
      }
      const settingsReads = (from: number) =>
        recorder!.calls
          .slice(from)
          .map(call => call.text)
          .filter(text => READS_SETTINGS.test(text));
      expect(settingsReads(afterStart)).toEqual([]);

      await captured!.set({ port: 8443 });
      const afterSave = recorder!.calls.length;
      for (let read = 0; read < 10; read++) {
        expect((await captured!.get()).port).toBe(8443);
      }
      expect(settingsReads(afterSave).length).toBeLessThanOrEqual(1);

      // Another copy of the app saves: the row changes in the database, and
      // nothing in this process is told. It is read within the interval.
      await probe!.executeQuery(
        `UPDATE ${quoted("nextly_plugin_settings")} SET ${quoted("value")} = '9000' WHERE ${quoted("owner")} = '${SETTINGS_PLUGIN.name}' AND ${quoted("key")} = 'port'`
      );
      await vi.waitFor(
        async () => expect((await captured!.get()).port).toBe(9000),
        { timeout: 4_000, interval: 250 }
      );
    }, 180_000);

    it("resolves each per-language table's readiness again within a schema reload, for a write inside a transaction", async () => {
      await productionStart(await deployed());
      const adapter = getService("adapter");
      // The control: the start left the kept table's verdict remembered.
      expect(cachedCompanionReadiness(adapter, companionOf(KEPT))).toBe(
        "ready"
      );

      // A reload, as a schema change another process made brings about: it
      // forgets every verdict, and answers once they are resolved again.
      expect(await reloadDynamicTables("[reads-once]")).toBe(true);

      // What a write inside a caller's own transaction reads, the only
      // readiness it may read there: with none, it refuses a Spanish value as
      // if the table were missing.
      expect(cachedCompanionReadiness(adapter, companionOf(KEPT))).toBe(
        "ready"
      );
    }, 180_000);

    it.runIf(dialect === "sqlite")(
      "serves a registry's timestamps as the start's one-time repair leaves them",
      async () => {
        const url = await deployed();
        // A registry row stored in milliseconds, as an earlier release's
        // migration statement wrote it, and the mark the repair leaves set
        // back to its first form (a date alone), which owes that repair, so
        // the measured start makes it after keeping its own registry reads.
        const setup = await adapterFor(url);
        await setup.executeQuery(
          `UPDATE "dynamic_collections" SET "created_at" = "created_at" * 1000 WHERE "slug" = '${KEPT}'`
        );
        await new MetaService(setup, consoleLogger).set(
          TIMESTAMP_REPAIR_META_KEY,
          new Date().toISOString()
        );
        await setup.disconnect().catch(() => undefined);

        await productionStart(url);
        // The control: the measured start made the repair.
        expect(texts(() => true).some(text => REPAIR_SCAN_MS.test(text))).toBe(
          true
        );
        // The registry's listing, as a screen or a widget listing the
        // collections reads it: the start keeps its own read of it, made
        // before the repair.
        const listed = (
          await getService(
            "collectionRegistryService"
          ).getAllCollectionsForRead()
        ).find(collection => collection.slug === KEPT);
        expect(listed).toBeDefined();
        // Read as the repair left it, not the date from before it, which as
        // seconds lies tens of thousands of years ahead.
        expect(new Date(listed!.createdAt).getUTCFullYear()).toBeLessThan(3000);
      },
      180_000
    );

    it.runIf(dialect === "sqlite")(
      "serves a registry's timestamps as they stand when the repair fails part way",
      async () => {
        const url = await deployed();
        // A collection and a Single stored in milliseconds, with the repair
        // owed, and the Singles' registry refusing the repair's update: the
        // repair rewrites the collection's row, then fails on the Single's.
        const setup = await adapterFor(url);
        await setup.executeQuery(
          `UPDATE "dynamic_collections" SET "created_at" = "created_at" * 1000 WHERE "slug" = '${KEPT}'`
        );
        await setup.executeQuery(
          `UPDATE "dynamic_singles" SET "created_at" = "created_at" * 1000 WHERE "slug" = 'prso_banner'`
        );
        await setup.executeQuery(
          `CREATE TRIGGER "prso_refuse_repair" BEFORE UPDATE ON "dynamic_singles" BEGIN SELECT RAISE(ABORT, 'refused'); END`
        );
        await new MetaService(setup, consoleLogger).set(
          TIMESTAMP_REPAIR_META_KEY,
          new Date().toISOString()
        );
        await setup.disconnect().catch(() => undefined);

        await productionStart(url);
        // The control: the repair ran and failed, so its mark is still owed.
        expect(texts(() => true).some(text => REPAIR_SCAN_MS.test(text))).toBe(
          true
        );
        const marker = await new MetaService(probe!, consoleLogger).getEntry(
          TIMESTAMP_REPAIR_META_KEY
        );
        expect(
          (
            (marker.present ? marker.value : undefined) as
              | { registries?: unknown }
              | undefined
          )?.registries
        ).not.toBe(true);
        const listed = (
          await getService(
            "collectionRegistryService"
          ).getAllCollectionsForRead()
        ).find(collection => collection.slug === KEPT);
        expect(listed).toBeDefined();
        // The collection's row as the repair rewrote it before it failed.
        expect(new Date(listed!.createdAt).getUTCFullYear()).toBeLessThan(3000);
      },
      180_000
    );

    it("serves a per-language table another process migrated into place, within five seconds, without a restart", async () => {
      const nextly = await productionStart(await deployed({ holdAside: true }));
      const spanishTitle = async () =>
        (
          (await nextly.find({
            collection: MISSING,
            locale: "es",
            overrideAccess: true,
          })) as { items: Array<{ title?: unknown }> }
        ).items[0]?.title;
      // Before: no per-language table, so no Spanish value is served.
      expect(await spanishTitle()).not.toBe("Puerto");

      // Another process's migration: the table made, and the schema version
      // moved by the statement a migration file carries.
      await probe!.executeQuery(
        `ALTER TABLE ${quoted(HELD)} RENAME TO ${quoted(companionOf(MISSING))}`
      );
      await probe!.executeQuery(schemaVersionStoreSql(dialect));

      await vi.waitFor(
        async () => expect(await spanishTitle()).toBe("Puerto"),
        {
          timeout: 5_000,
          interval: 250,
        }
      );
    }, 180_000);

    it("serves a per-language table made with no version to tell of it, within five seconds, and then lists no tables", async () => {
      const nextly = await productionStart(await deployed({ holdAside: true }));
      const spanishTitle = async () =>
        (
          (await nextly.find({
            collection: MISSING,
            locale: "es",
            overrideAccess: true,
          })) as { items: Array<{ title?: unknown }> }
        ).items[0]?.title;
      expect(await spanishTitle()).not.toBe("Puerto");

      await probe!.executeQuery(
        `ALTER TABLE ${quoted(HELD)} RENAME TO ${quoted(companionOf(MISSING))}`
      );
      await vi.waitFor(
        async () => expect(await spanishTitle()).toBe("Puerto"),
        { timeout: 5_000, interval: 250 }
      );
      // The control: a listing after the start found it.
      const listed = (from: number) =>
        recorder!.calls
          .slice(from)
          .filter(call => call.context !== true && readsCatalogue(call.text));
      expect(listed(0)).not.toEqual([]);

      // Nothing is missing now, so past the interval nothing is listed.
      const found = recorder!.calls.length;
      await new Promise(resolve => setTimeout(resolve, LISTED_EVERY_MS + 200));
      await tenRequests(nextly);
      expect(listed(found)).toEqual([]);
    }, 180_000);
  }
);
