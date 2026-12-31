/**
 * The AI permissions across the package's removal and return, on one SQLite
 * file started three times, each start through an adapter of its own:
 *
 * - with the package, the built-in roles get their AI permissions and a role
 *   made by hand is given "Use AI";
 * - with the package removed, and its permissions marked orphaned as `nextly
 *   migrate` marks them once a recorded migration no longer declares them,
 *   the permission list stops offering the three, and every role keeps its
 *   grants of them;
 * - with the package added again, the three are offered again and each role
 *   holds what it held before;
 * - added to a site that ran without it, with a role made by hand, the
 *   built-in roles get their AI permissions and the hand-made role none.
 *
 * The orphaning itself is called here as `nextly migrate` calls it
 * (`markOrphanedPermissions`), rather than through the CLI: the path from a
 * migration created after the package's removal to the mark is core's, and
 * core's `migrate-orphans-permissions.integration.test.ts` runs it through
 * `migrate:create` and `migrate` for a plugin's permission on every dialect.
 * What this file adds is the package's own permissions and roles across it.
 *
 * SQLite only, as the package's removal case is.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import {
  createTestNextly,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";

import { ai } from "./index";
import { AI_PLUGIN_NAME } from "./name";

const trusted = { overrideAccess: true } as const;
const AI_PERMISSIONS = ["manage-ai-settings", "run-bulk-ai-jobs", "use-ai"];
const SLOW = 180_000;

/** The package, configured with one provider it never calls here. */
const withAI = () =>
  ai({
    providers: [
      {
        kind: "openai-compatible",
        id: "stub",
        baseURL: "http://localhost:9/v1",
      },
    ],
  });

/** A start on the SQLite file at `url`, with `plugins`, through an adapter of its own. */
async function start(
  url: string,
  plugins: ReturnType<typeof withAI>[]
): Promise<TestNextly> {
  const adapter = createSqliteAdapter({ url });
  await adapter.connect();
  return createTestNextly({ adapter, plugins, seedPublic: true });
}

/** The AI permissions the permission list offers, sorted. */
async function offered(site: TestNextly): Promise<string[]> {
  const listed = await site.nextly.permissions.find({
    ...trusted,
    limit: 1000,
  });
  return listed.items
    .map(permission => String(permission.slug))
    .filter(slug => AI_PERMISSIONS.includes(slug))
    .sort();
}

/**
 * Every grant of an AI permission, as `role:permission`, sorted: read from
 * the tables themselves, since a permission the list no longer offers is still
 * granted there.
 */
async function grants(site: TestNextly): Promise<string[]> {
  const rows = await site.adapter.executeQuery<{ role: string; slug: string }>(
    "SELECT r.slug AS role, p.slug AS slug FROM role_permissions rp" +
      " JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id"
  );
  return rows
    .filter(row => AI_PERMISSIONS.includes(row.slug))
    .map(row => `${row.role}:${row.slug}`)
    .sort();
}

describe("the AI permissions when the package is added, removed and added again (sqlite)", () => {
  it(
    "stop being offered once orphaned, keep every role's grants, and are offered with the same grants on its return",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "nextly-ai-permissions-"));
      const url = `file:${join(dir, "site.db")}`;
      // A start handed its own adapter provisions nothing, so the environment
      // it validates names the database here, as a deployment's does.
      vi.stubEnv("DB_DIALECT", "sqlite");
      vi.stubEnv("DATABASE_URL", url);
      try {
        let before: string[];
        const first = await start(url, [withAI()]);
        try {
          const useAI = (
            await first.nextly.permissions.find({ ...trusted, limit: 1000 })
          ).items.find(permission => permission.slug === "use-ai");
          if (useAI === undefined) throw new Error("no use-ai to grant");
          await first.nextly.roles.create({
            data: {
              name: "Reviewer",
              slug: "reviewer",
              permissionIds: [String(useAI.id)],
            },
          });
          before = await grants(first);
          // The fixture is what it claims: the presets and the role made by
          // hand hold the permissions before the package goes.
          expect(before).toEqual([
            "admin:manage-ai-settings",
            "admin:run-bulk-ai-jobs",
            "admin:use-ai",
            "author:use-ai",
            "editor:use-ai",
            "reviewer:use-ai",
          ]);
          // What `nextly migrate` does when a recorded migration speaks for the
          // package and no longer declares its permissions.
          await first
            .getService("permissionSeedService")
            .markOrphanedPermissions([], { owners: new Set([AI_PLUGIN_NAME]) });
        } finally {
          await first.destroy();
        }

        const removed = await start(url, []);
        try {
          expect(await offered(removed)).toEqual([]);
          expect(await grants(removed)).toEqual(before);
        } finally {
          await removed.destroy();
        }

        const returned = await start(url, [withAI()]);
        try {
          expect(await offered(returned)).toEqual(AI_PERMISSIONS);
          expect(await grants(returned)).toEqual(before);
        } finally {
          await returned.destroy();
        }
      } finally {
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    SLOW
  );

  it(
    "added to a site that ran without it, gives the built-in roles their AI permissions and a role made by hand none",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "nextly-ai-upgrade-"));
      const url = `file:${join(dir, "site.db")}`;
      vi.stubEnv("DB_DIALECT", "sqlite");
      vi.stubEnv("DATABASE_URL", url);
      try {
        const before = await start(url, []);
        try {
          // A role needs a permission of its own; any one the site has will do.
          const some = (
            await before.nextly.permissions.find({ ...trusted, limit: 1 })
          ).items[0];
          if (some === undefined) throw new Error("the site has no permission");
          await before.nextly.roles.create({
            data: {
              name: "Reviewer",
              slug: "reviewer",
              permissionIds: [String(some.id)],
            },
          });
          // The fixture is what it claims: a site with no AI permissions yet,
          // and a role of its own.
          expect(await offered(before)).toEqual([]);
          const roles = await before.nextly.roles.find({
            ...trusted,
            limit: 100,
          });
          expect(roles.items.map(role => role.slug)).toContain("reviewer");
        } finally {
          await before.destroy();
        }

        const upgraded = await start(url, [withAI()]);
        try {
          expect(await offered(upgraded)).toEqual(AI_PERMISSIONS);
          expect(await grants(upgraded)).toEqual([
            "admin:manage-ai-settings",
            "admin:run-bulk-ai-jobs",
            "admin:use-ai",
            "author:use-ai",
            "editor:use-ai",
          ]);
        } finally {
          await upgraded.destroy();
        }
      } finally {
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    SLOW
  );
});
