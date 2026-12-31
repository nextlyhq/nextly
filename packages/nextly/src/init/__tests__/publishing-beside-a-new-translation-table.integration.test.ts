/**
 * A write made right after a missing translation table appears uses that table, on every configured
 * dialect: publishing and unpublishing every language, and a Single's save.
 *
 * A production server remembers a missing translation table until it next looks, a moment later.
 * An entity whose only text is inside a repeater runs without its table: its rows are on the main
 * table, and its status is the main row's alone. `nextly migrate` makes the table from that row,
 * a status for the default language included. An unpublish that went by what is remembered would
 * then move the main row's status and leave the new table's as published, which is what readers of
 * each language are answered by.
 *
 * The table is made as `nextly migrate` makes it (`ensureLocalizedCompanions`), on a connection of
 * its own, whose readiness this server's never reads. The server looks for its missing tables just
 * before, and its clock is then held still, so its next look is not due whatever the machine takes.
 */

// Set before anything reads it (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import { ensureLocalizedCompanions } from "../../cli/commands/dev-build";
import {
  defineCollection,
  defineConfig,
  defineSingle,
  number,
  repeater,
  text,
} from "../../config";
import { createAdapter } from "../../database/factory";
import { getDialectTables } from "../../database/index";
import { SchemaRegistry } from "../../database/schema-registry";
import { shutdownServices } from "../../di/register";
import { getService } from "../../di/service-access";
import { getNextly, shutdownNextly, startSettled } from "../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";
import { parsedValue } from "../../shared/lib/json-column-value";
import { sanitizeConfig } from "../../shared/types/config";

// The layout every installation runs, which a start holds the database to.
perLanguageStorageSuite();

const FAQS = "pbnt_faqs";
const NOTICE = "pbnt_notice";
const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };

const items = () =>
  repeater({
    name: "items",
    fields: [text({ name: "question" }), number({ name: "rank" })],
  });
const collections = () => [
  defineCollection({
    slug: FAQS,
    localized: true,
    status: true,
    fields: [items()],
  }),
];
const singles = () => [
  defineSingle({
    slug: NOTICE,
    localized: true,
    status: true,
    fields: [items()],
  }),
];

const ANY_VERSION = { _overwrite: true } as const;

describe.each(getConfiguredTestDialects())(
  "a write right after its translation table is made (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: (() => Promise<void>) | undefined;
    let watching: DrizzleAdapter;
    /** The published entry and the published Single's document. */
    let entryId: string;
    let rowId: string;
    /** The tables, main and translations, of each. */
    let tables: Record<"collection" | "single", string>;

    const quoted = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    const adapterFor = async () =>
      (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as unknown as DrizzleAdapter;
    const query = (statement: string) =>
      watching.executeQuery<Record<string, unknown>>(statement);
    const configured = () =>
      sanitizeConfig(
        defineConfig({
          localization: LOCALIZATION,
          collections: collections(),
          singles: singles(),
        })
      ) as never;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-pbnt-"));
        url = `file:${join(dir, "site.db")}`;
        drop = async () => rmSync(dir, { recursive: true, force: true });
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_pbnt");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      watching = await adapterFor();

      const setup = await adapterFor();
      const t = await createTestNextly({
        adapter: setup as never,
        localization: LOCALIZATION,
        collections: collections(),
        singles: singles(),
      });
      const data = {
        items: [{ question: "When?", rank: 1 }],
        status: "published",
      };
      const entry = await t.nextly.create({
        collection: FAQS,
        data: { title: "Tides", ...data },
        overrideAccess: true,
      });
      entryId = String((entry.item as { id: unknown }).id);
      await t.nextly.updateSingle({
        slug: NOTICE,
        data: { ...data, ...ANY_VERSION },
        overrideAccess: true,
      });
      const [registered] = await query(
        `SELECT ${quoted("table_name")} AS name FROM ${quoted("dynamic_singles")} WHERE ${quoted("slug")} = '${NOTICE}'`
      );
      tables = { collection: `dc_${FAQS}`, single: String(registered?.name) };
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);

      // As a release from before a repeater's text was kept apart left them: no translations
      // table, and the text in the rows on the main one.
      for (const table of Object.values(tables)) {
        const [main] = await query(
          `SELECT ${quoted("id")} AS id, ${quoted("items")} AS items FROM ${quoted(table)}`
        );
        const [row] = parsedValue(main?.items) as { id: string }[];
        if (table === tables.single) rowId = row!.id;
        const whole = JSON.stringify([
          { id: row!.id, question: "When?", rank: 1 },
        ]);
        await query(
          `UPDATE ${quoted(table)} SET ${quoted("items")} = '${whole}'`
        );
        await query(`DROP TABLE ${quoted(`${table}_locales`)}`);
      }
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
    }, 120_000);

    afterEach(async () => {
      vi.restoreAllMocks();
      await shutdownNextly();
      await shutdownServices();
      await watching.disconnect().catch(() => undefined);
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop?.();
      drop = undefined;
    }, 60_000);

    /** A server that remembers both tables missing, and then the tables made beside it. */
    async function serverWithTablesJustMade() {
      const nextly = await getNextly({ config: configured() });
      await startSettled();
      await nextly.find({ collection: FAQS, overrideAccess: true });
      await nextly.findSingle({ slug: NOTICE, overrideAccess: true });
      const now = performance.now();
      vi.spyOn(performance, "now").mockReturnValue(now);

      const other = await adapterFor();
      // With Nextly's own tables registered, as the command's connection has them.
      const registry = new SchemaRegistry(dialect);
      registry.registerStaticSchemas(getDialectTables(dialect));
      other.setTableResolver(registry);
      const say = () => undefined;
      await ensureLocalizedCompanions(
        configured(),
        other as never,
        {
          logger: { debug: say, info: say, warn: say, error: say },
        } as never,
        "afterApply",
        { supervised: true }
      );
      await other.disconnect().catch(() => undefined);
      // CONTROL: each table is there, its default language published as its main row is.
      for (const kind of ["collection", "single"] as const) {
        expect(await statusesOf(kind)).toEqual(["published", "published"]);
      }
      return nextly;
    }

    /** The main row's status, then each language's. */
    async function statusesOf(kind: "collection" | "single") {
      const table = tables[kind];
      const main = await query(
        `SELECT ${quoted("status")} AS status FROM ${quoted(table)}`
      );
      const languages = await query(
        `SELECT ${quoted("_status")} AS status FROM ${quoted(`${table}_locales`)}`
      );
      return [...main, ...languages].map(row => row.status);
    }

    it("unpublishing every language of an entry leaves none published", async () => {
      await serverWithTablesJustMade();

      await getService("collectionsHandler").unpublishAllLocales({
        collectionName: FAQS,
        entryId,
        data: ANY_VERSION,
        overrideAccess: true,
      });

      expect(await statusesOf("collection")).toEqual(["draft", "draft"]);
    }, 120_000);

    it("unpublishing every language of a Single leaves none published", async () => {
      await serverWithTablesJustMade();

      await getService("singleEntryService").publishParts(
        { slug: NOTICE, data: ANY_VERSION, overrideAccess: true },
        { direction: "unpublish", locales: "all", shared: true }
      );

      expect(await statusesOf("single")).toEqual(["draft", "draft"]);
    }, 120_000);

    /** Takes the document down in both tables, as they are read by the publish that follows. */
    async function takeDown(kind: "collection" | "single") {
      const table = tables[kind];
      await query(`UPDATE ${quoted(table)} SET ${quoted("status")} = 'draft'`);
      await query(
        `UPDATE ${quoted(`${table}_locales`)} SET ${quoted("_status")} = 'draft'`
      );
    }

    it("publishing every language of an entry is taken", async () => {
      await serverWithTablesJustMade();
      await takeDown("collection");

      const published = await getService(
        "collectionsHandler"
      ).publishAllLocales({
        collectionName: FAQS,
        entryId,
        data: ANY_VERSION,
        overrideAccess: true,
      });

      expect(published).toMatchObject({ success: true });
      expect(await statusesOf("collection")).toEqual([
        "published",
        "published",
      ]);
    }, 120_000);

    it("publishing every language of a Single is taken", async () => {
      await serverWithTablesJustMade();
      await takeDown("single");

      const published = await getService(
        "singleEntryService"
      ).publishAllLocales(NOTICE, { data: ANY_VERSION, overrideAccess: true });

      expect(published).toMatchObject({ success: true });
      expect(await statusesOf("single")).toEqual(["published", "published"]);
    }, 120_000);

    it("a Single's save keeps its text, in the new table", async () => {
      const nextly = await serverWithTablesJustMade();

      await nextly.updateSingle({
        slug: NOTICE,
        data: {
          items: [{ id: rowId, question: "How low?", rank: 1 }],
          status: "published",
          ...ANY_VERSION,
        },
        overrideAccess: true,
      });

      const [english] = await query(
        `SELECT ${quoted("items")} AS items FROM ${quoted(`${tables.single}_locales`)} WHERE ${quoted("_locale")} = 'en'`
      );
      expect(JSON.stringify(parsedValue(english?.items))).toContain("How low?");
    }, 120_000);
  }
);
