/**
 * A site whose database is one release behind its code still starts.
 *
 * A release that adds a field to one of the page builder's collections adds a
 * column, and a development start adds it only AFTER every plugin's `onReady`
 * has run; a production site adds it with `nextly migrate` before it starts,
 * but a site started without that step is in the same place. So the start's
 * own reads of the page builder's collections must not stop the start on a
 * column that is not there yet: a start that stops never reaches the step
 * that adds it, and every start after it stops the same way.
 *
 * Each case starts a site, takes one of the newer columns away as a database
 * from before it holds it (renamed, so it can be put back as it was), starts
 * again, and then starts with the column back, as the next start after the
 * one that adds it.
 *
 * @module __tests__/start-before-migration.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type CreateTestNextlyOptions,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import {
  carryOverMark,
  holdSetsCarryOverForTestHarness,
  isCarriedRecord,
  SETS_CARRY_OVER_CONTEXT_KEY,
} from "../default-layout/carry-over";
import { CARRY_OVER_UNFINISHED } from "../default-layout/sets-pass";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import { readLayoutSettings } from "../default-layout/store";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { readSiteOption } from "../site-option-read";

import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "./site-database-harness";

/** The start passes' mark in the plugin's options table (`start-pass`). */
const START_PASS_OPTION = "address-claims-settled";

/** What the probe plugin hands the test: the plugin database. */
interface Probe {
  db?: PluginDatabase;
  dialect?: Parameters<typeof carryOverMark>[1];
}

function probePlugin(probe: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/start-before-migration-probe",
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
  "a start on a database one release behind (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let database: SiteDatabase | undefined;
    const probe: Probe = {};
    let warnings: string[] = [];

    const logger: NonNullable<CreateTestNextlyOptions["logger"]> = {
      debug() {},
      info() {},
      warn(message, meta) {
        warnings.push(
          meta === undefined
            ? String(message)
            : `${String(message)} ${JSON.stringify(meta)}`
        );
      },
      error() {},
    };

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      await database?.drop();
      database = undefined;
      warnings = [];
      holdSetsCarryOverForTestHarness(true);
      vi.unstubAllEnvs();
    });

    async function startOn(
      on: SiteDatabase,
      carryOver: "held" | "released" = "held"
    ): Promise<TestNextly> {
      await current?.destroy();
      current = undefined;
      holdSetsCarryOverForTestHarness(carryOver === "held");
      current = await createTestNextly({
        adapter: await adapterOn(on),
        logger,
        plugins: [pageBuilder(), probePlugin(probe)],
      });
      return current;
    }

    /** Rename one column of a table, as a database before or after it. */
    async function renameColumn(
      on: SiteDatabase,
      table: string,
      from: string,
      to: string
    ): Promise<void> {
      const q = (name: string) =>
        dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
      const raw = await adapterOn(on);
      try {
        await raw.executeQuery(
          `ALTER TABLE ${q(table)} RENAME COLUMN ${q(from)} TO ${q(to)}`
        );
      } finally {
        await raw.disconnect();
      }
    }

    function siteOption(name: string): Promise<string | null> {
      if (probe.db === undefined) throw new Error("the probe did not boot");
      return readSiteOption(probe.db, name);
    }

    function mark() {
      if (probe.db === undefined || probe.dialect === undefined) {
        throw new Error("the probe did not boot");
      }
      return carryOverMark(probe.db, probe.dialect);
    }

    /** Remove the start passes' mark, so the next start owes them a run. */
    async function forgetStartPasses(): Promise<void> {
      if (probe.db === undefined) throw new Error("the probe did not boot");
      const { siteOptions } = await import("../schema/tables");
      const { eq } = await import("@nextlyhq/plugin-sdk/db");
      await probe.db
        .delete(siteOptions)
        .where(eq(probe.db.table(siteOptions).name, START_PASS_OPTION));
    }

    it("starts without a template column the release added, says which, and checks the template addresses at the next start", async () => {
      database = await siteDatabase(dialect, "start_before_templates");
      await startOn(database);
      // The start passes ran once: the mark the next start would skip by.
      await vi.waitFor(
        async () => expect(await siteOption(START_PASS_OPTION)).not.toBeNull(),
        { timeout: 15_000 }
      );
      await forgetStartPasses();
      await current?.destroy();
      current = undefined;

      // The templates table as a site from before named template alternates.
      await renameColumn(
        database,
        "dc_templates",
        "alternate_of",
        "alternate_of_later"
      );
      warnings = [];
      await startOn(database);
      const skipped = warnings.filter(line =>
        line.includes("template addresses set in the admin were not checked")
      );
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toContain("alternateOf");
      expect(skipped[0]).toContain("nextly db:sync");
      // The passes that read the same templates wait for the next start.
      expect(await siteOption(START_PASS_OPTION)).toBeNull();
      await current?.destroy();
      current = undefined;

      // The column added, as the development start's apply or a migration
      // adds it: the next start checks, and runs the passes.
      await renameColumn(
        database,
        "dc_templates",
        "alternate_of_later",
        "alternate_of"
      );
      warnings = [];
      await startOn(database);
      expect(
        warnings.filter(line =>
          line.includes("template addresses set in the admin were not checked")
        )
      ).toEqual([]);
      await vi.waitFor(
        async () => expect(await siteOption(START_PASS_OPTION)).not.toBeNull(),
        { timeout: 15_000 }
      );
    });

    it("starts without a page column the carry-over reads, keeps the sets, and carries them over at the next start", async () => {
      database = await siteDatabase(dialect, "start_before_pages");
      const t = await startOn(database, "held");
      const settings = await readLayoutSettings(t.nextly, {
        layouts: LAYOUTS_SLUG,
        settings: PAGE_BUILDER_SETTINGS_SLUG,
      });
      if (settings.defaultLayout === null) {
        throw new Error("the start seeded no default set");
      }
      // A page on the site's default set, as an upgrading site has them.
      await t.nextly.create({
        collection: PAGES_SLUG,
        data: {
          title: "Home",
          slug: "home",
          content: { formatVersion: 1, kind: "page", nodes: [] },
          layout: settings.defaultLayout,
          status: "published",
        },
        overrideAccess: true,
        context: { [SETS_CARRY_OVER_CONTEXT_KEY]: true },
      });
      await current?.destroy();
      current = undefined;

      // The pages table as a site from before pages chose their own header.
      await renameColumn(database, "dc_pages", "header", "header_later");
      warnings = [];
      await startOn(database, "released");
      expect(
        warnings.some(
          line =>
            line.startsWith(CARRY_OVER_UNFINISHED) && line.includes("header")
        )
      ).toBe(true);
      expect(isCarriedRecord(await mark().read())).toBe(false);
      const sets = await current!.nextly.find({
        collection: LAYOUTS_SLUG,
        status: "all",
        depth: 0,
        overrideAccess: true,
        context: { [SETS_CARRY_OVER_CONTEXT_KEY]: true },
      });
      expect(sets.items.length).toBeGreaterThan(0);
      await current?.destroy();
      current = undefined;

      await renameColumn(database, "dc_pages", "header_later", "header");
      warnings = [];
      await startOn(database, "released");
      expect(
        warnings.some(line => line.startsWith(CARRY_OVER_UNFINISHED))
      ).toBe(false);
      expect(isCarriedRecord(await mark().read())).toBe(true);
    });
  }
);
