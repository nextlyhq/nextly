/**
 * The components' read carried once to the roles that held the retired
 * layouts read, against a real instance.
 *
 * An upgraded site is laid out here by hand: a fresh boot never held the
 * layouts read, so the test boots, waits for the boot's own carry (which
 * finds nothing to carry and marks done), removes the marker, and puts the
 * rows an install upgraded from the sets' storage keeps — the read-layouts
 * permission, and a custom role holding it alone. The carry is then run the
 * way the boot runs it.
 *
 * What separates a correct carry from a plausible broken one:
 * - a role holding read-layouts alone gains read-components, and a role
 *   holding both is left as it is;
 * - the marker is there after the carry, and a second run, and a run that
 *   lost its marker, grants nothing twice;
 * - taking read-components away after the carry stays taken;
 * - a fresh install, where nothing holds the retired read, is marked done
 *   with nothing granted.
 *
 * @module __tests__/choices-read-carry.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { eq } from "@nextlyhq/plugin-sdk/db";
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  isUniqueViolation,
  type PluginDatabase,
} from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  carryChoicesRead,
  CHOICES_READ_CARRIED_OPTION,
  lastCarryAtStart,
} from "../choices-read-carry";
import { COMPONENTS_SLUG } from "../collections/components";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { siteOptions } from "../schema/tables";
import { readSiteOption } from "../site-option-read";

/** What a probe plugin reaches: the page builder's own tables. */
interface Probe {
  db?: PluginDatabase;
  dialect?: Parameters<typeof isUniqueViolation>[0];
}

/** The probe, so the tests reach the plugin's own options table. */
function probePlugin(probe: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/choices-read-carry-probe",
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
  "the components' read carried to the retired read's holders (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    const probe: Probe = {};

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /** The probe's database, once the boot handed it over. */
    function db(): PluginDatabase {
      if (probe.db === undefined) throw new Error("the probe did not boot");
      return probe.db;
    }

    /** The carry, run the way the boot runs it, waited for. */
    function carryOf(t: TestNextly): Promise<void> {
      if (probe.db === undefined || probe.dialect === undefined) {
        throw new Error("the probe did not boot");
      }
      return carryChoicesRead({
        components: COMPONENTS_SLUG,
        db: probe.db,
        dialect: probe.dialect,
        warn: () => {},
        nextly: t.nextly,
      });
    }

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder(), probePlugin(probe)],
      });
      // The boot's own carry has run: on the fresh site it found nothing to
      // carry and marked done. The tests below remove that marker before
      // they lay the upgraded site's rows down.
      await lastCarryAtStart();
      return current;
    }

    /** A role's holdings, as the slugs the role editor lists them by. */
    async function held(t: TestNextly, roleId: string): Promise<string[]> {
      const holdings = await t.nextly.roles.getPermissions({ id: roleId });
      return holdings.map(permission => permission.slug).sort();
    }

    /** The components' read, as the boot seeds it. */
    async function componentsReadId(t: TestNextly): Promise<string> {
      const found = await t.nextly.permissions.find({
        action: "read",
        resource: COMPONENTS_SLUG,
        limit: 500,
      });
      const exact = found.items.find(
        permission =>
          permission.action === "read" &&
          permission.resource === COMPONENTS_SLUG
      );
      if (exact === undefined) throw new Error("read-components is not seeded");
      return exact.id;
    }

    /**
     * The rows a site upgraded from the sets' storage keeps: the retired
     * read, a custom role holding it alone, and one holding it beside the
     * components' read already.
     */
    async function upgradedRoles(
      t: TestNextly
    ): Promise<{ layoutsOnly: string; both: string }> {
      const retired = await t.nextly.permissions.create({
        data: {
          action: "read",
          resource: "layouts",
          name: "Read Layouts",
          slug: "read-layouts",
        },
      });
      const layoutsRead = retired.item.id;
      const componentsRead = await componentsReadId(t);
      const alone = await t.nextly.roles.create({
        data: {
          name: "Sets reader",
          slug: "sets-reader",
          permissionIds: [layoutsRead],
        },
      });
      const both = await t.nextly.roles.create({
        data: {
          name: "Sets and components",
          slug: "sets-and-components",
          permissionIds: [layoutsRead, componentsRead],
        },
      });
      return { layoutsOnly: alone.item.id, both: both.item.id };
    }

    /** The carry's marker, as the options table holds it. */
    function marker(): Promise<string | null> {
      return readSiteOption(db(), CHOICES_READ_CARRIED_OPTION);
    }

    /** Take the marker back, so the next run carries again. */
    async function forgetCarry(): Promise<void> {
      await db()
        .delete(siteOptions)
        .where(eq(db().table(siteOptions).name, CHOICES_READ_CARRIED_OPTION));
    }

    it("grants the components' read to a role holding the retired read alone", async () => {
      const t = await boot();
      await forgetCarry();
      const { layoutsOnly, both } = await upgradedRoles(t);
      const bothBefore = await held(t, both);
      expect(bothBefore).toContain("read-layouts");
      expect(bothBefore).toContain("read-components");

      await carryOf(t);

      // The role that held the retired read alone keeps its view: it holds
      // the read the choices are admitted by now, beside the retired one,
      // which taking off is nobody's act here.
      expect(await held(t, layoutsOnly)).toEqual([
        "read-components",
        "read-layouts",
      ]);
      // A role holding both already is left as it was.
      expect(await held(t, both)).toEqual(bothBefore);
      // And the carry is recorded.
      expect(await marker()).not.toBeNull();
    });

    it("grants nothing twice, and a later removal stays taken", async () => {
      const t = await boot();
      await forgetCarry();
      const { layoutsOnly } = await upgradedRoles(t);
      await carryOf(t);
      const afterFirst = await held(t, layoutsOnly);
      expect(afterFirst).toContain("read-components");

      // A second run, marker and all, grants nothing.
      await carryOf(t);
      expect(await held(t, layoutsOnly)).toEqual(afterFirst);

      // Nor does a run that lost its marker: a role the first run reached
      // holds the read already, so a retry grants it nothing.
      await forgetCarry();
      await carryOf(t);
      expect(await held(t, layoutsOnly)).toEqual(afterFirst);
      expect(await marker()).not.toBeNull();

      // The administrator takes the components' read away, as the role
      // editor does, by setting the role to what it should hold.
      const holdings = await t.nextly.roles.getPermissions({
        id: layoutsOnly,
      });
      await t.nextly.roles.setPermissions({
        roleId: layoutsOnly,
        permissionIds: holdings
          .filter(permission => permission.slug !== "read-components")
          .map(permission => permission.id),
      });
      // Every later start finds the marker and carries nothing: taken once,
      // the grant stays taken.
      await carryOf(t);
      expect(await held(t, layoutsOnly)).toEqual(["read-layouts"]);
      expect(await marker()).not.toBeNull();
    });

    it("marks a fresh install done with nothing granted", async () => {
      const t = await boot();
      // The boot's own carry ran against a site where nothing holds the
      // retired read: nothing granted, and done all the same.
      expect(await marker()).not.toBeNull();
      for (const role of (await t.nextly.roles.find({ limit: 500 })).items) {
        expect(await held(t, role.id)).not.toContain("read-layouts");
      }
    });
  }
);
