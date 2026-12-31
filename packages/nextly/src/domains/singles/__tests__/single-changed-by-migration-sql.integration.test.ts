/**
 * What a migration file's own SQL does to a Single's registration is told to
 * plugins by event, once the unit commits, on every dialect: a Single it
 * registers by `single.created`, a label it changes by `single.renamed`.
 *
 * The separating properties: the event comes after the commit and only for a
 * slug the unit's statements added or a label they changed (a row upserted
 * again with the label it had is not told); a unit that fails after either
 * rolls back and tells no one; no plugin code runs inside the migration's transaction (the
 * in-transaction hook is not called on this path); and a listener that throws
 * does not fail the migration.
 *
 * @module domains/singles/__tests__/single-changed-by-migration-sql.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, expect, it, vi } from "vitest";

import { SingleEvents } from "../../../events/event-names";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { runMigrationStatements } from "../../schema/migrate/migration-transaction";
import { buildSingleMetadataUpsert } from "../../schema/ui-schema/metadata-sql";

/** What the watching plugin heard by event, and what its hook was told. */
const heard: string[] = [];
const hooked: string[] = [];
/** Whether a second listener throws on every `single.created`. */
const throwing = { on: false };

let current: TestNextly | undefined;

afterEach(async () => {
  heard.length = 0;
  hooked.length = 0;
  throwing.on = false;
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    plugins: [
      definePlugin({
        name: "@test/migration-single-watcher",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          ctx.events.on(SingleEvents.Created, () => {
            if (throwing.on) throw new Error("a listener that fails");
          });
          ctx.events.on(SingleEvents.Created, event => {
            heard.push((event.payload as { slug: string }).slug);
          });
          ctx.events.on(SingleEvents.Renamed, event => {
            const { slug, label } = event.payload as {
              slug: { from: string; to: string };
              label: { from: string; to: string };
            };
            heard.push(
              `${slug.from}->${slug.to} "${label.from}"->"${label.to}"`
            );
          });
          ctx.hooks.onSingleRename({
            inTransaction: async ({ slug }) => {
              hooked.push(slug.to);
            },
          });
          ctx.hooks.onSingleCreate({
            inTransaction: async ({ slug }) => {
              hooked.push(slug);
            },
          });
        },
      }),
    ],
  });
  current = t;
  return t;
}

/** The registry upsert a migration file carries for a Single. */
const upsertOf = (slug: string, dialect: TestDialect, label = slug): string =>
  buildSingleMetadataUpsert(
    {
      slug,
      labels: { singular: label, plural: label },
      fields: [{ name: "title", type: "text" }],
    } as never,
    dialect as never
  );

/**
 * A ledger write that fails: it runs in the unit's transaction once every
 * statement has, so the unit rolls back after its changes were read. A
 * statement that fails would stop the unit before that, and prove nothing of
 * when the events go.
 */
const ledgerFails = (): Promise<void> =>
  Promise.reject(new Error("the ledger write fails"));

async function labelOf(
  t: TestNextly,
  slug: string
): Promise<string | undefined> {
  const row = await t
    .getService("singleRegistryService")
    .getSingleForWrite(slug);
  return row?.label;
}

async function registered(t: TestNextly, slug: string): Promise<boolean> {
  const row = await t
    .getService("singleRegistryService")
    .getSingleForWrite(slug);
  return row !== null && row !== undefined;
}

describeEachDialect("a Single a migration file's SQL registers", dialect => {
  const slug = `smf_${dialect.slice(0, 2)}_home`;

  it("is told by single.created once the unit commits, and runs no hook inside it", async () => {
    const t = await boot(dialect);

    await runMigrationStatements(t.adapter, [upsertOf(slug, dialect)], {
      source: "0001_single.sql",
      transaction: true,
    });

    expect(await registered(t, slug)).toBe(true);
    await vi.waitFor(() => expect(heard).toEqual([slug]));
    expect(hooked).toEqual([]);
  });

  it("tells nothing for a Single upserted again with the label it had", async () => {
    const t = await boot(dialect);
    await runMigrationStatements(t.adapter, [upsertOf(slug, dialect)], {
      source: "0001_single.sql",
      transaction: true,
    });
    await vi.waitFor(() => expect(heard).toEqual([slug]));

    await runMigrationStatements(t.adapter, [upsertOf(slug, dialect)], {
      source: "0002_single_again.sql",
      transaction: true,
    });

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toEqual([slug]);
  });

  it("tells a changed label once by single.renamed after the commit, and runs no hook inside it", async () => {
    const t = await boot(dialect);
    await runMigrationStatements(t.adapter, [upsertOf(slug, dialect)], {
      source: "0001_single.sql",
      transaction: true,
    });
    await vi.waitFor(() => expect(heard).toEqual([slug]));

    await runMigrationStatements(
      t.adapter,
      [upsertOf(slug, dialect, "Front page")],
      { source: "0002_relabel.sql", transaction: true }
    );

    expect(await labelOf(t, slug)).toBe("Front page");
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    // Nothing more arrives later: the change was told once.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard.slice(1)).toEqual([
      `${slug}->${slug} "${slug}"->"Front page"`,
    ]);
    expect(hooked).toEqual([]);
  });

  it("tells nothing when the unit fails after changing a label, and rolls it back", async () => {
    const t = await boot(dialect);
    await runMigrationStatements(t.adapter, [upsertOf(slug, dialect)], {
      source: "0001_single.sql",
      transaction: true,
    });
    await vi.waitFor(() => expect(heard).toEqual([slug]));

    await expect(
      runMigrationStatements(
        t.adapter,
        [upsertOf(slug, dialect, "Front page")],
        { source: "0002_fails.sql", transaction: true },
        ledgerFails
      )
    ).rejects.toThrow("the ledger write fails");

    expect(await labelOf(t, slug)).toBe(slug);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toEqual([slug]);
  });

  it("tells nothing when the unit fails after registering one, and rolls it back", async () => {
    const t = await boot(dialect);

    await expect(
      runMigrationStatements(
        t.adapter,
        [upsertOf(slug, dialect)],
        { source: "0001_fails.sql", transaction: true },
        ledgerFails
      )
    ).rejects.toThrow("the ledger write fails");

    expect(await registered(t, slug)).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toEqual([]);
  });

  it("does not fail the migration when a listener throws", async () => {
    const t = await boot(dialect);
    throwing.on = true;

    await expect(
      runMigrationStatements(t.adapter, [upsertOf(slug, dialect)], {
        source: "0001_single.sql",
        transaction: true,
      })
    ).resolves.toBe(1);

    expect(await registered(t, slug)).toBe(true);
    await vi.waitFor(() => expect(heard).toEqual([slug]));
  });
});
