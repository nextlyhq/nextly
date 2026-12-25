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
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { defineCollection, text } from "nextly/config";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  carryChoicesRead,
  CHOICES_READ_CARRIED_OPTION,
  type ChoicesReadCarryDirectApi,
  choicesReadTargetCollection,
  lastCarryAtStart,
} from "../choices-read-carry";
import { COMPONENTS_SLUG } from "../collections/components";
import { PATTERNS_SLUG } from "../collections/patterns";
import { LAYOUT_CHOICES_ROUTE_PATH } from "../layout-choices-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import { siteOptions } from "../schema/tables";
import { readSiteOption } from "../site-option-read";
import { getDialectTables, loadDialectTables } from "nextly";
import { person } from "./transfer-harness";

const ORIGIN = "http://localhost";

/** What a probe plugin reaches: the page builder's own tables. */
interface Probe {
  db?: PluginDatabase;
  dialect?: Parameters<typeof isUniqueViolation>[0];
}

/** The probe, so the tests reach the plugin's own options table — and, when
 * asked, the host collection whose components a site may keep instead. */
function probePlugin(probe: Probe, hostCollection = false): PluginDefinition {
  return definePlugin({
    name: "@test/choices-read-carry-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    ...(hostCollection
      ? {
          contributes: {
            collections: [
              defineCollection({
                slug: "site-components",
                labels: {
                  singular: "Site component",
                  plural: "Site components",
                },
                fields: [text({ name: "title", label: "Title" })],
              }),
            ],
          },
        }
      : {}),
    init(ctx) {
      probe.db = ctx.db;
      probe.dialect = ctx.dialect;
    },
  });
}

describe("the carry's target collection", () => {
  it("is the host's own component store's collection, when one is set", () => {
    expect(
      choicesReadTargetCollection(
        { componentReadiness: { collection: "site-components" } },
        { collections: {} }
      )
    ).toBe("site-components");
  });

  it("follows a host's rename of the components collection", () => {
    expect(
      choicesReadTargetCollection(
        {},
        { collections: { [COMPONENTS_SLUG]: "host_components" } }
      )
    ).toBe("host_components");
  });

  it("is the plugin's own components collection when nothing is set", () => {
    expect(choicesReadTargetCollection({}, { collections: {} })).toBe(
      COMPONENTS_SLUG
    );
  });

  it("is the collection the plugin's wiring names", async () => {
    // The wiring passes the target to the carry. Its source is held to the
    // helper, so a revert to a hand-written selection fails here rather
    // than granting a read the choices route does not ask for.
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(
      new URL("../plugin.ts", import.meta.url),
      "utf8"
    );
    expect(source).toContain("choicesReadTargetCollection(opts, ctx.self)");
  });
});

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

    /** The session cookie of `userId`, holding `roleIds`. */
    async function sessionOf(
      t: TestNextly,
      userId: string,
      roleIds: string[]
    ): Promise<string> {
      const user = await t.nextly.users.findByID({ id: userId });
      if (user === null) throw new Error(`no user ${userId}`);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: null,
          roleIds,
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** The choices route's answer for a session cookie. */
    async function choicesFor(
      cookie: string
    ): Promise<{ status: number; body: Record<string, unknown> }> {
      const handlers = createDynamicHandlers();
      const sub = LAYOUT_CHOICES_ROUTE_PATH.split("/").filter(Boolean);
      const url = `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}`;
      const response = await handlers.GET(
        new Request(url, { headers: { cookie, origin: ORIGIN } }),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      const text = await response.text();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = {};
      }
      return { status: response.status, body };
    }

    /** The carry, handed the database the probe reached. */
    function carryOn(
      t: TestNextly,
      components: string,
      nextly: ChoicesReadCarryDirectApi
    ): Promise<void> {
      return carryChoicesRead({
        components,
        db: db(),
        dialect: probe.dialect!,
        warn: () => {},
        nextly,
      });
    }

    /** Mark a permission row the way an upgrade leaves a retired one:
     * orphaned — off the catalogue, still held by the roles that hold it. */
    async function markRetired(
      t: TestNextly,
      permissionId: string
    ): Promise<void> {
      await loadDialectTables(dialect);
      const tables = getDialectTables(dialect);
      await (
        db() as unknown as {
          raw: {
            update: (table: unknown) => {
              set: (values: Record<string, unknown>) => {
                where: (where: unknown) => Promise<unknown>;
              };
            };
          };
        }
      ).raw
        .update(tables.permissions)
        .set({ orphanedAt: new Date() })
        .where(eq(tables.permissions.id, permissionId));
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

    it("carries the read the choices route admits by, on a site whose components live in another collection", async () => {
      // This site keeps its components in a collection of its own
      // (`componentReadiness.collection`, declared by the probe), so the
      // choices route admits that collection's read
      // (layout-choices-route's admission), not the plugin's own components
      // read — and the carry must grant the one the wiring hands it.
      current = await createTestNextly({
        dialect,
        plugins: [
          pageBuilder({
            componentReadiness: { collection: "site-components" },
          }),
          probePlugin(probe, true),
        ],
      });
      await lastCarryAtStart();
      await forgetCarry();
      const t = current;
      const { layoutsOnly } = await upgradedRoles(t);
      const who = await person(t, "sets-reader");
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(who, layoutsOnly);
      expect(assigned.success).toBe(true);
      const cookie = await sessionOf(t, who, [layoutsOnly]);

      // The old wiring's target, the plugin's own components read: granted,
      // and the store's read — the one the choices route's admission asks
      // for, on a site whose components live elsewhere — is still missing.
      // That is the finding: the route reaches this role only past its
      // drawing fallback, never as its own reader.
      await carryOn(t, COMPONENTS_SLUG, t.nextly);
      expect(await held(t, layoutsOnly)).toContain("read-components");
      expect(await held(t, layoutsOnly)).not.toContain(
        "read-site-components"
      );

      // The wiring's target now, the collection the admission names: the
      // role holds the read the route asks for, and the route answers.
      await forgetCarry();
      await carryOn(t, "site-components", t.nextly);
      expect(await held(t, layoutsOnly)).toContain("read-site-components");
      expect((await choicesFor(cookie)).status).toBe(200);
    });

    it("adds the read under the role's lock, so a change made while it runs survives", async () => {
      const t = await boot();
      await forgetCarry();
      const { layoutsOnly } = await upgradedRoles(t);
      const patterns = await t.nextly.permissions.find({
        action: "read",
        resource: PATTERNS_SLUG,
        limit: 500,
      });
      const patternsRead = patterns.items.find(
        permission =>
          permission.action === "read" && permission.resource === PATTERNS_SLUG
      );
      if (patternsRead === undefined) {
        throw new Error("read-patterns is not seeded");
      }

      // An administrator grants the role another permission in the window
      // between the carry's read of the role and its write: the proxy answers
      // the carry's read and performs the administrator's change, so the
      // write that follows the read lands after it, as a real race does.
      let raced = false;
      const racing = {
        ...t.nextly,
        roles: {
          ...t.nextly.roles,
          async getPermissions(args: { id: string }) {
            const held = await t.nextly.roles.getPermissions(args);
            if (!raced && args.id === layoutsOnly) {
              raced = true;
              const current = await t.nextly.roles.getPermissions({
                id: layoutsOnly,
              });
              await t.nextly.roles.setPermissions({
                roleId: layoutsOnly,
                permissionIds: [
                  ...new Set([...current.map(p => p.id), patternsRead.id]),
                ],
              });
            }
            return held;
          },
        },
      };

      await carryOn(t, COMPONENTS_SLUG, racing as ChoicesReadCarryDirectApi);

      // The carry's own grant is there, and the administrator's grant the
      // carry's read never saw is still there too.
      const after = await held(t, layoutsOnly);
      expect(after).toContain("read-components");
      expect(after).toContain("read-patterns");
    });

    it("answers the mutation shape for an add, with the outcome in item", async () => {
      const t = await boot();
      const componentsRead = await componentsReadId(t);
      const patterns = await t.nextly.permissions.find({
        action: "read",
        resource: PATTERNS_SLUG,
        limit: 500,
      });
      const patternsRead = patterns.items.find(
        permission =>
          permission.action === "read" && permission.resource === PATTERNS_SLUG
      );
      if (patternsRead === undefined) {
        throw new Error("read-patterns is not seeded");
      }
      const role = await t.nextly.roles.create({
        data: {
          name: "Shape",
          slug: "shape-role",
          permissionIds: [componentsRead],
        },
      });

      // An add the role holds already answers the mutation shape, and added
      // is false: nothing was written.
      const held = await t.nextly.roles.addPermission({
        roleId: role.item.id,
        action: "read",
        resource: COMPONENTS_SLUG,
        overrideAccess: true,
      });
      expect(typeof held.message).toBe("string");
      expect(held.item.added).toBe(false);

      // A new one answers the shape with added: true.
      const added = await t.nextly.roles.addPermission({
        roleId: role.item.id,
        action: "read",
        resource: PATTERNS_SLUG,
        overrideAccess: true,
      });
      expect(typeof added.message).toBe("string");
      expect(added.item.added).toBe(true);
    });

    it("carries a retired read held by its renamed identity", async () => {
      const t = await boot();
      await forgetCarry();
      // A renamed host collection's read, as an upgraded site keeps it: the
      // permission was seeded under the name the collection carried when it
      // was declared; the drop leaves the row owned by this plugin and
      // marked orphaned — off the catalogue, and only on the roles that
      // hold it. Laid down here as the upgraded site's row is.
      const retired = await t.nextly.permissions.create({
        data: {
          action: "read",
          resource: "site_layouts",
          name: "Read Site layouts",
          slug: "read-site_layouts",
        },
      });
      const alone = await t.nextly.roles.create({
        data: {
          name: "Renamed sets reader",
          slug: "renamed-sets-reader",
          permissionIds: [retired.item.id],
        },
      });
      await markRetired(t, retired.item.id);

      await carryOn(t, COMPONENTS_SLUG, t.nextly);

      // The retired read is carried whatever the collection was called, and
      // the store's read reaches the role beside it.
      const after = await held(t, alone.item.id);
      expect(after).toContain("read-site_layouts");
      expect(after).toContain("read-components");
      expect(await marker()).not.toBeNull();
    });

    it("leaves a role holding another package's retired read alone", async () => {
      const t = await boot();
      await forgetCarry();
      // Another package's own retired read: orphan-marked like the layouts
      // read, owned by someone else. The carry carries the layouts read's
      // holders, not every holder of every retired read.
      const other = await t.nextly.permissions.create({
        data: {
          action: "read",
          resource: "other_thing",
          name: "Read Other thing",
          slug: "read-other_thing",
        },
      });
      const alone = await t.nextly.roles.create({
        data: {
          name: "Other reader",
          slug: "other-reader",
          permissionIds: [other.item.id],
        },
      });
      await markRetired(t, other.item.id);

      await carryOn(t, COMPONENTS_SLUG, t.nextly);

      // Nothing carried to it: the read it holds was never the layouts
      // read, and the components' read is not granted beside it.
      expect(await held(t, alone.item.id)).toEqual(["read-other_thing"]);
      expect(await marker()).not.toBeNull();
    });

    it("carries nothing to a live collection whose name merely says layout", async () => {
      const t = await boot();
      await forgetCarry();
      // A collection this install still declares, named as if it were the
      // retired one's cousin: its read is live, on the catalogue, and no
      // retired layouts read. A role holding it alone is carried nothing.
      const cousin = await t.nextly.permissions.create({
        data: {
          action: "read",
          resource: "layout_templates",
          name: "Read Layout templates",
          slug: "read-layout_templates",
        },
      });
      const alone = await t.nextly.roles.create({
        data: {
          name: "Cousin reader",
          slug: "cousin-reader",
          permissionIds: [cousin.item.id],
        },
      });

      await carryOn(t, COMPONENTS_SLUG, t.nextly);

      expect(await held(t, alone.item.id)).toEqual(["read-layout_templates"]);
      expect(await marker()).not.toBeNull();
    });
  }
);
