/**
 * Every way a field group can be created has to leave one that actually works.
 *
 * A create that writes a registry row describing a `fg_<slug>` table it never made answers success,
 * and every later read and write to that field group then fails against the database. A test of the
 * response or of the derived table name cannot see that, so these assert the OUTCOME against a real
 * database: the physical table exists.
 *
 * 🔴 The REST route is proved a level up rather than here, and the reason is worth stating plainly
 * so nobody reads its absence as coverage. It is permission-gated, the test harness has no way to
 * authenticate a request, and faking a session would test the fake. What matters is that the
 * dispatcher and the route share ONE implementation: these cases prove that implementation provisions the
 * table on a live database, and `field-group-route-delegates.test.ts` proves the route reaches it
 * instead of writing the row itself. Neither half stands alone.
 *
 * Every case runs as a development server does, where a create builds its table at once. Anywhere
 * else every transport writes the migration, records the field group pending and builds nothing,
 * for the deploy's `nextly migrate` to apply; `field-group-and-single-saves` holds that case.
 *
 * Self-skips per dialect on the standard rule: SQLite always runs, the servers run when their URL
 * is set, and each dialect gets its own throwaway database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dispatchComponents } from "../../../dispatcher/handlers/component-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

let current: TestNextly | undefined;

// A field group's Builder create builds its table in development only; anywhere else it writes the
// migration for the deploy's `nextly migrate` and records the group pending, with no table. These
// cases judge the table a create leaves, so they run as a development server does. `vi.stubEnv`
// rather than assigning: `NODE_ENV` is declared read-only.
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
});

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/** The registry's own view of a slug, or undefined when it holds none. */
async function registryRow(
  instance: TestNextly,
  slug: string
): Promise<{ migrationStatus?: string; tableName?: string } | undefined> {
  const registry = instance.getService("fieldGroupRegistryService");
  return (await registry.getComponentBySlug(slug)) ?? undefined;
}

const FIELDS = [
  { name: "heading", type: "text" },
  { name: "weight", type: "number" },
];

for (const dialect of getConfiguredTestDialects()) {
  describe(`every field-group create transport provisions its table — ${dialect}`, () => {
    // Per-dialect slugs: the suites share one process, so a name reused across them turns a leaked
    // row into a duplicate-slug rejection in a later suite rather than a failure where it leaked.
    const viaDispatcher = `fg_${dialect.slice(0, 2)}_disp`;

    it("the dispatcher creates the table", async () => {
      current = await createTestNextly({ dialect });

      await dispatchComponents(
        "createComponent",
        {},
        { slug: viaDispatcher, label: "Via dispatcher", fields: FIELDS }
      );

      const row = await registryRow(current, viaDispatcher);
      // The recorded outcome FIRST: it names the problem, where a bare "table missing" only says
      // the end state is wrong.
      expect(row?.migrationStatus).toBe("applied");
      expect(await current.adapter.tableExists(`fg_${viaDispatcher}`)).toBe(
        true
      );
    });

    it("refuses a create whose slug names a table another field group owns", async () => {
      current = await createTestNextly({ dialect });

      // Two DIFFERENT slugs naming ONE physical table, which is the case a slug-keyed check cannot
      // see: a slug is normalised on its way to a table name, so these two are `fg_<...>_held`
      // alike while looking like two free slugs.
      const held = `fg_${dialect.slice(0, 2)}_held`;
      const collides = held.replace(/_held$/, "-held");

      await dispatchComponents(
        "createComponent",
        {},
        { slug: held, label: "Holds the table", fields: FIELDS }
      );

      // Refused before any DDL, naming both addresses, rather than by whatever the database says
      // when the unique index on `table_name` stops the insert. The distinction is the whole point:
      // reaching the insert means the DDL and the runtime re-registration have already run, and the
      // second of those rebinds the EXISTING field group to this request's fields. The address rule
      // sees the two share a snake_case form before the table check sees they share a table.
      await expect(
        dispatchComponents(
          "createComponent",
          {},
          {
            slug: collides,
            label: "Wants the same table",
            fields: [{ name: "different", type: "text" }],
          }
        )
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: { errors: [{ code: "SLUG_SAME_SNAKE_CASE" }] },
      });

      // The field group that owns the table is untouched, which is what a refusal before the DDL
      // buys. Its own fields still describe it.
      const row = await registryRow(current, held);
      expect(row?.migrationStatus).toBe("applied");
      expect(await current.adapter.tableExists(`fg_${held}`)).toBe(true);
    });
  });
}
