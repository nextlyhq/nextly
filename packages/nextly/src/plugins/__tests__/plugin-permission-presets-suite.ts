/**
 * A plugin's permission that names the preset roles it is for, as the start's
 * seeding grants it: on a fresh site, and on a site seeded before the plugin
 * was added, which is what an upgrade or a later install looks like to the
 * seeder. Each case reads the roles' grants back from the database, and the
 * same plugin's permission declared without `presets` is the control: it
 * reaches Admin alone, as a plugin's permission always has.
 */
import { afterEach, describe, expect, it } from "vitest";

import { clearServices } from "../../di/register";
import { definePlugin, type PluginDefinition } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const trusted = { overrideAccess: true } as const;
const NAMED = "use-presettest";
const UNDECLARED = "run-presettest-jobs";

/** A plugin with one permission naming its presets and one naming none. */
const presetPlugin: PluginDefinition = definePlugin({
  name: "@test/presets",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    permissions: [
      {
        action: "use",
        resource: "presettest",
        label: "Use the test feature",
        presets: ["admin", "editor", "author"],
      },
      { action: "run", resource: "presettest-jobs", label: "Run its jobs" },
    ],
  },
});

function boot(
  dialect: TestDialect,
  plugins: PluginDefinition[],
  adapter?: TestNextly["adapter"]
): Promise<TestNextly> {
  return createTestNextly({
    // A start on an earlier start's adapter is handed that adapter alone: given
    // a dialect too, it would provision a database of its own and release the
    // earlier start's, dropping it under the adapter both share.
    ...(adapter !== undefined
      ? { adapter }
      : dialect === "sqlite"
        ? {}
        : { dialect }),
    plugins,
    // The start's permission and preset seeding, as a real start runs it.
    seedPublic: true,
  });
}

/** Which of the preset roles hold `slug`, read from the stored grants. */
async function holdersOf(site: TestNextly, slug: string): Promise<string[]> {
  const roles = await site.nextly.roles.find({ ...trusted, limit: 100 });
  const holders: string[] = [];
  for (const slugOfRole of ["admin", "editor", "author", "viewer"]) {
    const role = roles.items.find(r => r.slug === slugOfRole);
    if (role === undefined) continue;
    const granted = await site.nextly.roles.getPermissions({
      ...trusted,
      id: role.id,
    });
    if (granted.some(permission => permission.slug === slug)) {
      holders.push(slugOfRole);
    }
  }
  return holders;
}

export function describePluginPermissionPresets(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  (configured ? describe : describe.skip)(
    `a plugin's permission that names its presets (${dialect})`,
    () => {
      let last: TestNextly | undefined;
      afterEach(async () => {
        await last?.destroy();
        last = undefined;
      });

      it("reaches each preset it names on a fresh site, Editor and Author included", async () => {
        last = await boot(dialect, [presetPlugin]);
        expect(await holdersOf(last, NAMED)).toEqual([
          "admin",
          "editor",
          "author",
        ]);
        expect(await holdersOf(last, UNDECLARED)).toEqual(["admin"]);
      }, 180_000);

      // Two starts on one database stand for the upgrade. The test harness
      // drops a provisioned database when the next start begins, so on
      // PostgreSQL and MySQL the second start would find the first one's gone:
      // this case runs on SQLite, where the seeding it exercises is the same
      // code, and the fresh-site case above runs on every dialect.
      it.skipIf(dialect !== "sqlite")(
        "reaches them on a site seeded before the plugin was added",
        async () => {
          const before = await boot(dialect, []);
          expect(await holdersOf(before, NAMED)).toEqual([]);
          // The next start on the same database, now with the plugin: the
          // seeding an upgrade or a later install runs.
          clearServices();
          last = await boot(dialect, [presetPlugin], before.adapter);
          expect(await holdersOf(last, NAMED)).toEqual([
            "admin",
            "editor",
            "author",
          ]);
          expect(await holdersOf(last, UNDECLARED)).toEqual(["admin"]);
        },
        240_000
      );
    }
  );
}
