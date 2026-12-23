/**
 * A site with no header & footer sets starts with its own header and footer,
 * against a real instance on every configured dialect.
 *
 * What separates a correct release from a plausible broken one:
 * - a fresh site's first start makes the starter header and footer the
 *   site's default header and footer, with no set made, recorded or removed
 *   on the way, and the carry-over recorded as done;
 * - a site that already holds pages but no set (the carry-over never started)
 *   takes the same path: no set is made, and no page's history gains an
 *   entry;
 * - the first header an author publishes on such a site takes the untouched
 *   starter's place as the site's default header, with no set to fill.
 *
 * @module default-layout/fresh-start.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type CreateTestNextlyOptions,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "../__tests__/site-database-harness";
import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { siteOptions } from "../schema/tables";

import {
  carryOverMark,
  holdSetsCarryOverForTestHarness,
  isCarriedRecord,
  SETS_CARRY_OVER_CONTEXT_KEY,
  SETS_CARRY_OVER_OPTION,
} from "./carry-over";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import { starterRecordStore, type StarterRecord } from "./starter-record";
import { readLayoutSettings } from "./store";

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

/** The context the sets' retirement admits, so their store can be read. */
const AS_CARRY_OVER = { [SETS_CARRY_OVER_CONTEXT_KEY]: true };

const AUTHOR = { id: "author-1" };

type Row = Record<string, unknown>;

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h1" },
});

/** What a probe plugin reaches: the page builder's options table. */
interface Probe {
  db?: PluginDatabase;
  dialect?: Parameters<typeof carryOverMark>[1];
}

function probePlugin(probe: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/fresh-start-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    init(ctx) {
      probe.db = ctx.db;
      probe.dialect = ctx.dialect;
    },
  });
}

describe.each(getConfiguredTestDialects())(
  "a site with no header & footer sets starts with its own (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let database: SiteDatabase | undefined;
    const probe: Probe = {};
    let warnings: string[] = [];

    const logger: NonNullable<CreateTestNextlyOptions["logger"]> = {
      debug() {},
      info() {},
      warn(message) {
        warnings.push(String(message));
      },
      error() {},
    };

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      await database?.drop();
      database = undefined;
      warnings = [];
      // This package's harness holds the carry-over back for every other suite.
      holdSetsCarryOverForTestHarness(true);
      vi.unstubAllEnvs();
    });

    /** Start the site on its database, as a real site starts: nothing held. */
    async function start(): Promise<TestNextly> {
      await current?.destroy();
      database ??= await siteDatabase(dialect, "fresh_start");
      holdSetsCarryOverForTestHarness(false);
      current = await createTestNextly({
        adapter: await adapterOn(database),
        logger,
        plugins: [pageBuilder(), probePlugin(probe)],
      });
      return current;
    }

    function db(): PluginDatabase {
      if (probe.db === undefined) throw new Error("the probe did not boot");
      return probe.db;
    }

    async function starter(): Promise<StarterRecord> {
      if (probe.dialect === undefined) throw new Error("no dialect");
      const record = await starterRecordStore(db(), probe.dialect).read();
      if (record === null || record === "made") {
        throw new Error(`no readable starter record: ${String(record)}`);
      }
      return record;
    }

    async function carried(): Promise<boolean> {
      if (probe.dialect === undefined) throw new Error("no dialect");
      return isCarriedRecord(await carryOverMark(db(), probe.dialect).read());
    }

    /** Every set stored, read past the retirement. */
    async function sets(t: TestNextly): Promise<Row[]> {
      const found = await t.nextly.find({
        collection: LAYOUTS_SLUG,
        status: "all",
        limit: 10,
        depth: 0,
        overrideAccess: true,
        context: AS_CARRY_OVER,
      });
      return found.items as Row[];
    }

    /** A set made, said by the seed's own words in the log. */
    const madeASet = () =>
      warnings.some(words => /created and made the default/.test(words));

    async function page(t: TestNextly, slug: string): Promise<string> {
      const created = await t.nextly.create({
        collection: PAGES_SLUG,
        data: {
          title: slug,
          slug,
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [heading(`${slug}-body`, `Body of ${slug}`)],
          },
          status: "published",
        },
        overrideAccess: true,
      });
      return String((created.item as Row).id);
    }

    async function historyOf(t: TestNextly, id: string): Promise<number> {
      const listed = await t.nextly.versions.list({
        collection: PAGES_SLUG,
        id,
        limit: 50,
        overrideAccess: true,
      });
      return listed.items.length;
    }

    it("makes a fresh site's starter its default header and footer, with no set", async () => {
      const t = await start();

      const record = await starter();
      expect(record.set).toBeNull();
      const settings = await readLayoutSettings(t.nextly, SLUGS);
      expect(settings.parts.defaultHeader).toBe(record.header.id);
      expect(settings.parts.defaultFooter).toBe(record.footer.id);
      expect(settings.defaultLayout).toBeNull();
      expect(settings.seededLayout).toBeNull();
      expect(await sets(t)).toEqual([]);
      expect(madeASet()).toBe(false);
      expect(await carried()).toBe(true);
    });

    it("takes the same path on a site that holds pages but no set, and leaves their history as it was", async () => {
      let t = await start();
      const ids = [await page(t, "about"), await page(t, "contact")];
      const before = await Promise.all(ids.map(id => historyOf(t, id)));
      // As a site whose carry-over never started: its record is not there.
      await db()
        .delete(siteOptions)
        .where(eq(db().table(siteOptions).name, SETS_CARRY_OVER_OPTION));
      warnings = [];

      t = await start();

      expect(await carried()).toBe(true);
      expect(await sets(t)).toEqual([]);
      expect(madeASet()).toBe(false);
      expect(await Promise.all(ids.map(id => historyOf(t, id)))).toEqual(
        before
      );
      // The site's default stays the starter it already had.
      const record = await starter();
      const settings = await readLayoutSettings(t.nextly, SLUGS);
      expect(settings.parts.defaultHeader).toBe(record.header.id);
    });

    it("lets the first published header take the untouched starter's place as the site's default", async () => {
      const t = await start();
      const record = await starter();

      const created = await t.nextly.create({
        collection: COMPONENTS_SLUG,
        data: {
          title: "Our header",
          slug: "our-header",
          content: {
            formatVersion: 1,
            kind: "component",
            nodes: [heading("our-header-node", "Our header")],
          },
          area: "header",
          status: "published",
        },
        overrideAccess: true,
        user: AUTHOR,
      });
      const ours = String((created.item as Row).id);

      const settings = await readLayoutSettings(t.nextly, SLUGS);
      expect(settings.parts.defaultHeader).toBe(ours);
      // The footer, not published over, stays the starter's.
      expect(settings.parts.defaultFooter).toBe(record.footer.id);
    });
  }
);
