/**
 * System alerts against a real database, on every dialect.
 *
 * What only a database can show: that "Receive system alerts" is seeded with
 * its name and given to no preset role, held by a new site's super admins
 * through their bypass and given to an upgraded site's super-admin role as a
 * new permission; that an alert recorded through the real roles reaches
 * nobody when no one active holds the permission, and says so; that the
 * "Email system alerts" setting is stored and read back; and that the
 * one-time notice reaches the super admins of an upgraded site once, and
 * nobody on a site set up on this release.
 *
 * Who each alert reaches, and whether its summary email goes under the
 * setting and the environment override, through the real runner and jobs
 * pass: `jobs/__tests__/job-failed-notice-email.integration.test.ts`.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { audienceHolders, holdsAudience } from "../notice-audience";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { isSuperAdmin } from "../../../services/lib/permissions";
import { consoleLogger } from "../../../shared/types";
import { JOB_FAILED_NOTICE } from "../../jobs/job-failed-notice";
import { MetaService } from "../../meta/services/meta-service";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { NoticesService } from "../notices-service";
import {
  changeSystemAlertEmails,
  readSystemAlertEmails,
} from "../system-alert-emails";
import { SYSTEM_ALERTS_AUDIENCE } from "../system-alerts";
import {
  SYSTEM_ALERTS_MOVED_NOTICE,
  announceSystemAlertsMoved,
} from "../system-alerts-moved-notice";

const DAY = 24 * 60 * 60 * 1000;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/**
 * A site on this release: booted, then the permissions and preset roles a
 * start seeds, before any account exists.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  await seedPermissionsAndRolePresets();
  return current;
}

/** The permission ids each role holds, by the role's slug. */
async function grantsByRole(t: TestNextly): Promise<Map<string, Set<string>>> {
  const roles = await t.adapter.select<{ id: unknown; slug: unknown }>(
    "roles",
    { columns: ["id", "slug"] }
  );
  const grants = await t.adapter.select<{
    roleId: unknown;
    permissionId: unknown;
  }>("role_permissions", { columns: ["roleId", "permissionId"] });
  const slugOf = new Map(roles.map(row => [String(row.id), String(row.slug)]));
  const held = new Map<string, Set<string>>();
  for (const grant of grants) {
    const role = slugOf.get(String(grant.roleId));
    if (role === undefined) continue;
    const own = held.get(role) ?? new Set<string>();
    own.add(String(grant.permissionId));
    held.set(role, own);
  }
  return held;
}

/** One permission's row, by its slug. */
async function permission(t: TestNextly, slug: string) {
  const [row] = await t.adapter.select<{
    id: unknown;
    name: unknown;
    action: unknown;
    resource: unknown;
  }>("permissions", {
    columns: ["id", "name", "action", "resource"],
    where: { and: [{ column: "slug", op: "=", value: slug }] },
  });
  return row;
}

/** The moved notice's rows, by whose they are. */
async function movedNoticesFor(t: TestNextly): Promise<string[]> {
  const rows = await t.adapter.select<{ userId: unknown }>(NOTICES_TABLE, {
    columns: ["userId"],
    where: {
      and: [{ column: "kind", op: "=", value: SYSTEM_ALERTS_MOVED_NOTICE.key }],
    },
  });
  return rows.map(row => String(row.userId)).sort();
}

/** Give `userId` the built-in Admin role, as the preset seeding left it. */
async function giveAdminRole(t: TestNextly, userId: string): Promise<void> {
  const [preset] = await t.adapter.select<{ id: unknown }>("roles", {
    columns: ["id"],
    where: { and: [{ column: "slug", op: "=", value: "admin" }] },
  });
  expect(preset).toBeDefined();
  await (
    t.nextly as unknown as {
      users: {
        update(args: {
          id: string;
          data: Record<string, unknown>;
        }): Promise<unknown>;
      };
    }
  ).users.update({ id: userId, data: { roles: [String(preset?.id)] } });
}

/** The preset roles a start seeds, by slug (`auth/role-presets`). */
const PRESETS = ["admin", "editor", "author", "viewer"] as const;

/**
 * That no preset role holds `permissionId`, each preset having been seeded
 * with grants of its own, so the absence is of this permission alone and
 * never of a role that is missing; and that the Admin role holds the jobs
 * screen, which every system alert's holders also need.
 */
async function noPresetHolds(t: TestNextly, permissionId: string) {
  const held = await grantsByRole(t);
  for (const preset of PRESETS) {
    const grants = held.get(preset);
    expect(grants?.size ?? 0, preset).toBeGreaterThan(0);
    expect(grants?.has(permissionId), preset).toBe(false);
  }
  const manage = await permission(t, "manage-background-jobs");
  expect(held.get("admin")?.has(String(manage?.id))).toBe(true);
  return held;
}

describe.each(getConfiguredTestDialects())("system alerts (%s)", dialect => {
  it("seeds Receive system alerts with its name, given to no preset role, held by the first super admin through the bypass", async () => {
    const t = await boot(dialect);
    const receive = await permission(t, "receive-system-alerts");
    expect(receive).toMatchObject({
      name: "Receive system alerts",
      action: "receive",
      resource: "system-alerts",
    });
    await noPresetHolds(t, String(receive?.id));
    // A site set up on this release makes its super-admin role at its first
    // account, holding no rows: super admins hold every permission by the
    // bypass, this one included, while an Admin-role account does not.
    const owner = await seedLiveAuthor(t);
    const content = await seedLiveAuthor(t);
    await giveAdminRole(t, content);
    expect(await holdsAudience(owner, SYSTEM_ALERTS_AUDIENCE)).toBe(true);
    expect(await holdsAudience(content, SYSTEM_ALERTS_AUDIENCE)).toBe(false);
  });

  it("gives Receive system alerts to the super-admin role of a site upgraded to it, and to no preset role", async () => {
    const t = await boot(dialect);
    // The site before this release: its first account made, so its
    // super-admin role exists, and no "Receive system alerts" yet.
    await seedLiveAuthor(t);
    await t.adapter.delete("permissions", {
      and: [{ column: "slug", op: "=", value: "receive-system-alerts" }],
    });
    expect(await permission(t, "receive-system-alerts")).toBeUndefined();

    // The upgraded site's start seeds it, and hands it to super admins with
    // every new permission.
    await seedPermissionsAndRolePresets();
    const receive = await permission(t, "receive-system-alerts");
    expect(receive).toMatchObject({ action: "receive" });
    const held = await noPresetHolds(t, String(receive?.id));
    expect(held.get("super-admin")?.has(String(receive?.id))).toBe(true);
  });

  it("records a system alert for nobody when no one active holds the permission, and says so", async () => {
    const t = await boot(dialect);
    const owner = await seedLiveAuthor(t);
    const content = await seedLiveAuthor(t);
    await giveAdminRole(t, content);
    expect(await isSuperAdmin(owner)).toBe(true);
    // The control: while the super admin is active, it reaches them alone.
    const audience = JOB_FAILED_NOTICE.audience;
    expect(audience).toBeDefined();
    if (audience === undefined) return;
    expect(await audienceHolders(t.adapter, audience)).toEqual([owner]);
    // The site's only super admin is deactivated.
    await t.adapter.updateCount(
      "users",
      { isActive: false },
      { and: [{ column: "id", op: "=", value: owner }] }
    );
    const warn = vi.fn();
    const notices = new NoticesService({
      db: t.adapter,
      logger: { warn },
      audienceHolders: held => audienceHolders(t.adapter, held),
    });
    const written = await notices.recordForAudience({
      kind: JOB_FAILED_NOTICE,
      subjectId: "job:j1",
      occurrence: "j1@2026-12-01T00:00:00.000Z",
      data: { slug: "email:send", error: "SMTP refused" },
      actor: null,
    });
    expect(written).toEqual([]);
    const rows = await t.adapter.select<{ id: unknown }>(NOTICES_TABLE, {
      columns: ["id"],
      where: { and: [{ column: "kind", op: "=", value: "jobs.failed" }] },
    });
    expect(rows).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe(
      'No one receives system alerts; give "Receive system alerts" to a role.'
    );
  });

  it("stores the Email system alerts setting and reads it back", async () => {
    const t = await boot(dialect);
    const owner = await seedLiveAuthor(t);
    const meta = new MetaService(t.adapter, consoleLogger);
    // Nothing stored: on, as every site starts.
    expect(await readSystemAlertEmails(meta, {})).toMatchObject({
      enabled: true,
      setting: true,
      changedAt: null,
    });
    const recorded = vi.fn(async () => {});
    const change = (enabled: boolean) =>
      changeSystemAlertEmails(
        {
          meta,
          transaction: work =>
            t.adapter.transaction(tx => work(tx.getDrizzle())),
          recordChange: recorded,
        },
        { enabled, actor: { type: "user", id: owner }, env: {} }
      );
    expect((await change(false)).changed).toBe(true);
    // Read back through a store of its own, as another request reads it.
    const read = await readSystemAlertEmails(
      new MetaService(t.adapter, consoleLogger),
      {}
    );
    expect([read.enabled, read.setting]).toEqual([false, false]);
    expect(read.changedAt).not.toBeNull();
    // Asked again as it stands: nothing changes, nothing is recorded.
    expect((await change(false)).changed).toBe(false);
    expect((await change(true)).changed).toBe(true);
    expect((await readSystemAlertEmails(meta, {})).setting).toBe(true);
    expect(recorded).toHaveBeenCalledTimes(2);
  });

  it("tells each super admin of an upgraded site once that system alerts moved, and nobody on a site set up on this release", async () => {
    const t = await boot(dialect);
    const owner = await seedLiveAuthor(t);
    const content = await seedLiveAuthor(t);
    await giveAdminRole(t, content);
    const logger = { warn: vi.fn() };

    // A site set up on this release: the permission came before every
    // account, so nobody is told of a change they never saw.
    expect(
      await announceSystemAlertsMoved({ adapter: t.adapter, logger })
    ).toBe(0);
    expect(await movedNoticesFor(t)).toEqual([]);

    // The same accounts as an upgraded site's: made the day before the
    // permission arrived.
    await t.adapter.updateCount(
      "users",
      { createdAt: new Date(Date.now() - DAY) },
      { and: [{ column: "id", op: "IN", value: [owner, content] }] }
    );
    expect(
      await announceSystemAlertsMoved({ adapter: t.adapter, logger })
    ).toBe(1);
    // The super admin alone: the Admin-role account is not one.
    expect(await movedNoticesFor(t)).toEqual([owner]);

    // The next start finds it told and changes nothing.
    expect(
      await announceSystemAlertsMoved({ adapter: t.adapter, logger })
    ).toBe(0);
    expect(await movedNoticesFor(t)).toEqual([owner]);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
