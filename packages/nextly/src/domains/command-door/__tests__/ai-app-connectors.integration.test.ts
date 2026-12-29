/**
 * Who may connect AI apps, on every database: the setting as `nextly_meta`
 * keeps it, and real roles, assignments and inheritance.
 *
 * - An account with no role is not let in, whatever the choice; a super admin
 *   always is, through a role that inherits super-admin too.
 * - By default a built-in role lets its holder in; a role of the site's own
 *   does not, nor one that inherits a built-in role; a plugin's role based on
 *   a built-in one is made as one, and does.
 * - A chosen role counts by its id: renamed it still lets in, deleted it drops
 *   out, and with none left only super admins are let in.
 * - An assignment that has lapsed counts for nothing.
 * - A change applies to the next question.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { seedRolePresets } from "../../../database/seeders/role-presets";
import { seedAllPermissions } from "../../../init/seed-permissions";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { seedPluginRoles } from "../../../plugins/roles/seed-roles";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { SUPER_ADMIN_SLUG } from "../../../services/access/super-admin";
import { consoleLogger } from "../../../shared/types";
import { AI_APP_CONNECTORS_DEFAULT } from "../../ai/ai-contract";
import { MetaService } from "../../meta/services/meta-service";
import {
  AI_APP_CONNECTORS_META_KEY,
  mayConnectAIApps,
  type AIAppConnectorsChoice,
} from "../ai-app-connectors";

const PERSON = "ai-app-connector";

describeEachDialect("who may connect AI apps", dialect => {
  let current: TestNextly;
  let meta: MetaService;
  /** The roles this suite made, by the name each test calls them. */
  const ids: Record<string, string> = {};

  async function makeRole(name: string, isSystem: boolean): Promise<string> {
    const id = randomUUID();
    const now = new Date();
    await current.adapter.insert("roles", {
      id,
      name: `connect-${name}`,
      slug: `connect-${name}`,
      level: 10,
      isSystem,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  /** Give the person exactly these roles, lapsing at `expiresAt` when given. */
  async function holds(
    roleIds: readonly (string | undefined)[],
    expiresAt: Date | null = null
  ): Promise<void> {
    await current.adapter.delete("user_roles", {
      and: [{ column: "userId", op: "=", value: PERSON }],
    });
    for (const roleId of roleIds) {
      await current.adapter.insert("user_roles", {
        id: randomUUID(),
        userId: PERSON,
        roleId,
        expiresAt,
        createdAt: new Date(),
      });
    }
  }

  const inherits = (parentRoleId?: string, childRoleId?: string) =>
    current.adapter.insert("role_inherits", {
      id: randomUUID(),
      parentRoleId,
      childRoleId,
    });

  const choose = (choice: AIAppConnectorsChoice) =>
    meta.upsert(AI_APP_CONNECTORS_META_KEY, {
      changeId: randomUUID(),
      changedAt: new Date().toISOString(),
      changedBy: null,
      via: "settings",
      choice,
    });

  const letIn = () =>
    mayConnectAIApps({ adapter: current.adapter, meta }, PERSON);

  beforeAll(async () => {
    current = await createTestNextly({ dialect });
    meta = new MetaService(current.adapter, consoleLogger);
    await current.adapter.insert("users", {
      id: PERSON,
      email: "ai-app-connector@example.com",
      is_active: true,
    });
    ids.builtIn = await makeRole("built-in", true);
    ids.own = await makeRole("own", false);
    ids.ownUnderBuiltIn = await makeRole("own-under-built-in", false);
    ids.ownUnderSuperAdmin = await makeRole("own-under-super-admin", false);
    await inherits(ids.ownUnderBuiltIn, ids.builtIn);
    const [root] = await current.adapter.select<{ id: unknown }>("roles", {
      columns: ["id"],
      where: { and: [{ column: "slug", op: "=", value: SUPER_ADMIN_SLUG }] },
    });
    if (root === undefined) {
      ids.superAdmin = randomUUID();
      const now = new Date();
      await current.adapter.insert("roles", {
        id: ids.superAdmin,
        name: "Super Admin",
        slug: SUPER_ADMIN_SLUG,
        level: 1000,
        isSystem: true,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      ids.superAdmin = String(root.id);
    }
    await inherits(ids.ownUnderSuperAdmin, ids.superAdmin);
  }, 120_000);
  afterAll(async () => {
    await current?.destroy();
  });
  beforeEach(async () => {
    await meta.delete(AI_APP_CONNECTORS_META_KEY);
    await holds([]);
  });

  it("lets no account in that holds no role, whatever the choice", async () => {
    expect(await letIn()).toBe(false);
    const choices: AIAppConnectorsChoice[] = [
      { who: "default" },
      { who: "chosen", roleIds: [ids.builtIn ?? ""] },
      { who: "super-admins" },
    ];
    for (const choice of choices) {
      await choose(choice);
      expect(await letIn()).toBe(false);
    }
  });

  it("judges each role by the default until a site chooses, an inherited one never", async () => {
    for (const [held, isSystem] of [
      [ids.builtIn, true],
      [ids.own, false],
      [ids.ownUnderBuiltIn, false],
    ] as const) {
      await holds([held]);
      expect(await letIn()).toBe(
        AI_APP_CONNECTORS_DEFAULT.letsIn({ isSystem })
      );
    }
  });

  it("judges a plugin's role based on a built-in one as a built-in role", async () => {
    // Made as a start makes a role a plugin declares so, after the built-in
    // role it is based on.
    await seedAllPermissions();
    await seedRolePresets(current.adapter, consoleLogger);
    await seedPluginRoles(
      current.adapter,
      [
        {
          slug: "shop-editor",
          name: "Shop editor",
          permissionSlugs: [],
          level: 30,
          owner: "@test/shop",
          basedOn: "editor",
        },
      ],
      consoleLogger
    );
    const [made] = await current.adapter.select<{ id: unknown }>("roles", {
      columns: ["id"],
      where: { and: [{ column: "slug", op: "=", value: "shop-editor" }] },
    });
    if (made === undefined) throw new Error("the plugin's role was not made");
    await holds([String(made.id)]);
    expect(await letIn()).toBe(
      AI_APP_CONNECTORS_DEFAULT.letsIn({ isSystem: true })
    );
  });

  it("always lets a super admin in, by a role that inherits super-admin too", async () => {
    await choose({ who: "super-admins" });
    for (const held of [ids.superAdmin, ids.ownUnderSuperAdmin]) {
      await holds([held]);
      expect(await letIn()).toBe(true);
    }
    await holds([ids.builtIn]);
    expect(await letIn()).toBe(false);
  });

  it("keeps a chosen role by its id through a rename, and drops one that is deleted", async () => {
    const renamed = await makeRole("renamed", false);
    const deleted = await makeRole("deleted", false);
    await choose({ who: "chosen", roleIds: [renamed, deleted].sort() });
    await holds([renamed]);
    expect(await letIn()).toBe(true);
    await current.adapter.update(
      "roles",
      { name: "connect-new-name", slug: "connect-new-name" },
      { and: [{ column: "id", op: "=", value: renamed }] }
    );
    expect(await letIn()).toBe(true);

    await holds([deleted]);
    expect(await letIn()).toBe(true);
    for (const id of [deleted, renamed]) {
      await holds([]);
      await current.adapter.delete("roles", {
        and: [{ column: "id", op: "=", value: id }],
      });
    }
    // None is left: nobody but the super admins, never everybody.
    await holds([ids.builtIn, ids.own]);
    expect(await letIn()).toBe(false);
    await holds([ids.superAdmin]);
    expect(await letIn()).toBe(true);
  });

  it("counts no role whose assignment has lapsed", async () => {
    await choose({ who: "chosen", roleIds: [ids.own ?? ""] });
    await holds([ids.own], new Date(Date.now() + 60 * 60 * 1000));
    expect(await letIn()).toBe(true);
    await holds([ids.own], new Date(Date.now() - 60 * 60 * 1000));
    expect(await letIn()).toBe(false);
  });

  it("applies a change of the setting to the next question", async () => {
    await holds([ids.own]);
    await choose({ who: "chosen", roleIds: [ids.own ?? ""] });
    expect(await letIn()).toBe(true);
    await choose({ who: "super-admins" });
    expect(await letIn()).toBe(false);
  });
});
