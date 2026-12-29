/**
 * Two permissions with one slug between them, set up as `nextly migrate` sets
 * a site up (`seedPermissionsRolesAndPresets`) and as a start does: a slug is
 * the action and the resource joined, so `read-internal` on `documents` and
 * `read` on `internal-documents` are both `read-internal-documents`, and only
 * one of them can be stored.
 *
 * Whichever is kept out, everything else is set: the preset roles, the Public
 * role's reads and the roles the configuration declares. A role that names the
 * shared slug waits, and the Public role is not given the permission that has
 * it; one kept in step with a preset role is left whole as it is until then,
 * its other permissions included, and a line says so. What was kept out is named: as an error where the other one is left from
 * before, which a run can do nothing about, and as the run's failure where
 * both are declared.
 */
import { randomUUID } from "node:crypto";

import { afterEach, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import type { Logger } from "../../shared/types";
import {
  seedPermissionsAndRolePresets,
  seedPermissionsRolesAndPresets,
} from "../seed-permissions";

const SHARED = "read-internal-documents";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const readByAnyone = (slug: string) =>
  defineCollection({
    slug,
    fields: [text({ name: "title" })],
    access: { read: () => true },
    grants: { presets: ["admin"] },
  });

const roles = definePlugin({
  name: "@test/clash-roles",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    roles: [
      { slug: "waits", name: "Waits", level: 5, permissionSlugs: [SHARED] },
      {
        slug: "made",
        name: "Made",
        level: 5,
        permissionSlugs: ["read-notices"],
      },
    ],
  },
});

/** A plugin's role kept in step with Viewer, naming `named` besides. */
const keptRole = (named: string[]) =>
  definePlugin({
    name: "@test/clash-kept",
    version: "1.0.0",
    nextly: ">=0.0.1",
    contributes: {
      roles: [
        {
          slug: "kept",
          name: "Kept",
          level: 5,
          basedOn: "viewer",
          permissionSlugs: named,
        },
      ],
    },
  });

const config = {
  collections: [readByAnyone("internal-documents"), readByAnyone("notices")],
  plugins: [roles],
};

/** The configuration once it declares the other permission too. */
const both = {
  ...config,
  permissions: [{ action: "read-internal", resource: "documents" }],
};

describeEachDialect("a permission whose slug another one has", dialect => {
  /** The site before its first set-up, `read-internal` on `documents` stored already. */
  async function site(): Promise<TestNextly> {
    current = await createTestNextly({
      dialect: dialect as TestDialect,
      ...config,
    });
    const { adapter } = current;
    // Whatever this boot seeded of the slug, the other permission has it now.
    await adapter.delete("permissions", {
      and: [{ column: "slug", op: "=", value: SHARED }],
    });
    const now = new Date();
    await adapter.insert("permissions", {
      id: randomUUID(),
      name: "Read internal documents",
      slug: SHARED,
      action: "read-internal",
      resource: "documents",
      owner: null,
      createdAt: now,
      updatedAt: now,
    });
    return current;
  }

  /** The permissions a role holds, each as `action on resource`; null for no such role. */
  async function holds(t: TestNextly, slug: string): Promise<string[] | null> {
    const [role] = await t.adapter.select<{ id: string }>("roles", {
      where: { and: [{ column: "slug", op: "=", value: slug }] },
    });
    if (role === undefined) return null;
    const grants = await t.adapter.select<{ permissionId: string }>(
      "role_permissions",
      { where: { and: [{ column: "roleId", op: "=", value: role.id }] } }
    );
    const ids = new Set(grants.map(({ permissionId }) => permissionId));
    return (
      await t.adapter.select<{ id: string; action: string; resource: string }>(
        "permissions"
      )
    )
      .filter(({ id }) => ids.has(id))
      .map(({ action, resource }) => `${action} on ${resource}`)
      .sort();
  }

  /** What was logged as an error and as a warning, and the logger to hand on. */
  function listening(): {
    errors: string[];
    warnings: string[];
    logger: Logger;
  } {
    const errors: string[] = [];
    const warnings: string[] = [];
    const quiet = () => undefined;
    return {
      errors,
      warnings,
      logger: {
        debug: quiet,
        info: quiet,
        warn: (message: string) => warnings.push(message),
        error: (message: string) => errors.push(message),
      } as unknown as Logger,
    };
  }

  async function expectTheRestSet(t: TestNextly): Promise<void> {
    expect(await holds(t, "admin")).toEqual(
      expect.arrayContaining([
        "read on notices",
        "update on internal-documents",
      ])
    );
    expect(await holds(t, "public")).toEqual([
      "read on media",
      "read on notices",
    ]);
    expect(await holds(t, "made")).toEqual(["read on notices"]);
    expect(await holds(t, "waits"), "a role naming the shared slug").toBeNull();
  }

  it("sets everything else, and names the one kept out where the other is left from before", async () => {
    const t = await site();
    const { errors, logger } = listening();

    await seedPermissionsRolesAndPresets({
      adapter: t.adapter,
      logger,
      config,
    });

    await expectTheRestSet(t);
    expect(errors.filter(line => line.includes(SHARED))).toEqual([
      expect.stringMatching(
        /"read" on "internal-documents" was not added.*"read-internal" on "documents", which nothing declares any longer/
      ),
    ]);

    // Once the slug is free, the next run makes what waited.
    await t.adapter.delete("permissions", {
      and: [{ column: "resource", op: "=", value: "documents" }],
    });
    const again = listening();
    await seedPermissionsRolesAndPresets({
      adapter: t.adapter,
      logger: again.logger,
      config,
    });
    expect(again.errors).toEqual([]);
    expect(await holds(t, "waits")).toEqual(["read on internal-documents"]);
    expect(await holds(t, "public")).toContain("read on internal-documents");
  }, 120_000);

  it("sets everything else, then fails naming both, where both are declared", async () => {
    const t = await site();

    await expect(
      seedPermissionsRolesAndPresets({
        adapter: t.adapter,
        logger: listening().logger,
        config: both,
      })
    ).rejects.toMatchObject({
      logMessage: expect.stringMatching(
        /"read" on "internal-documents" was not added.*is also that of "read-internal" on "documents"/
      ),
    });

    await expectTheRestSet(t);
  }, 120_000);

  it.each([
    ["with the list it had", [SHARED, "read-notices"]],
    ["though its other permissions changed", [SHARED, "update-notices"]],
  ])(
    "leaves a role kept in step as it is, and says so, %s",
    async (_, named) => {
      current = await createTestNextly({
        dialect: dialect as TestDialect,
        ...config,
      });
      const { adapter } = current;
      const seed = (
        from: Parameters<typeof seedPermissionsRolesAndPresets>[0]["config"],
        logger: Logger
      ) => seedPermissionsRolesAndPresets({ adapter, logger, config: from });
      // Made while the slug names one permission: the collection's read.
      await seed(
        { ...config, plugins: [keptRole([SHARED, "read-notices"])] },
        listening().logger
      );
      const before = await holds(current, "kept");
      expect(before).toEqual(
        expect.arrayContaining([
          "read on internal-documents",
          "read on notices",
        ])
      );

      // Now the configuration declares the other one too.
      const { warnings, logger } = listening();
      await expect(
        seed({ ...both, plugins: [keptRole(named)] }, logger)
      ).rejects.toMatchObject({
        logMessage: expect.stringContaining(SHARED),
      });
      expect(await holds(current, "kept")).toEqual(before);
      expect(warnings.filter(line => line.includes('Role "kept"'))).toEqual([
        expect.stringContaining(`"${SHARED}"`),
      ]);

      // And once the slug names one again, it is brought back in step.
      await seed({ ...config, plugins: [keptRole(named)] }, listening().logger);
      expect(await holds(current, "kept")).toEqual(
        expect.arrayContaining([
          "read on internal-documents",
          named[1] === "read-notices" ? "read on notices" : "update on notices",
        ])
      );
    },
    120_000
  );

  it("sets everything else at a start", async () => {
    const t = await site();

    await seedPermissionsAndRolePresets();

    await expectTheRestSet(t);
  }, 120_000);
});
