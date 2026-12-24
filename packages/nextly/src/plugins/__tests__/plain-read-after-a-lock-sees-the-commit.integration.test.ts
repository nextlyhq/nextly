/**
 * A plain read a transaction makes after locking a row sees what another
 * connection committed to that row before the lock was taken, on every
 * dialect.
 *
 * Nextly's code decides from plain reads made after a row lock, expecting
 * them to see the latest commit, as PostgreSQL's READ COMMITTED gives them.
 * InnoDB's default, REPEATABLE READ, answers every plain read in a
 * transaction from one snapshot taken at its first read, so on MySQL such a
 * read could miss a commit the lock itself had waited for, and the
 * transaction decided on data that was already gone.
 *
 * The real path, through a plugin's public surface: writer A opens a
 * transaction (`collections.withTransaction`) and reads row R with a core
 * read on that transaction (`findEntryByIdInTransaction` with `lock:
 * "none"`), which starts its snapshot. Writer B, on a connection of its own,
 * changes R through the Direct API and commits. A then locks R (`lock:
 * "update"`), decides from a plain read of it, and writes what it decided.
 *
 * The separating property is what A's plain read answers once A holds the
 * lock: B's commit, or the value from before it. The locking read in between
 * is asserted to see B's commit, so a stale plain read can only come from the
 * transaction's snapshot, never from B's write not having landed. A decision
 * on the stale value overwrites B's committed change, which the stored row
 * then shows.
 *
 * SQLite runs one transaction at a time, so B waits for A to end there and
 * the race cannot be set up: it runs on PostgreSQL and MySQL.
 */
import { afterEach, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import { definePlugin, type PluginContext } from "../plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

import { describeEachDialect } from "./helpers/dialect-matrix";

// Suite-local slug: integration files share fixed system-table names.
const ROWS = "txlockread_rows";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Boot a plugin owning the rows. */
async function boot(dialect: TestDialect): Promise<PluginContext> {
  let captured: PluginContext | undefined;
  current = await createTestNextly({
    dialect,
    plugins: [
      definePlugin({
        name: "@test/tx-lock-then-read",
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: {
          collections: [
            defineCollection({ slug: ROWS, fields: [text({ name: "title" })] }),
          ],
        },
        init(ctx) {
          captured = ctx;
        },
      }),
    ],
  });
  if (!captured) throw new Error("the plugin's init did not run");
  return captured;
}

function handle(): TestNextly {
  if (!current) throw new Error("not booted");
  return current;
}

describeEachDialect("a plain read after a row lock", dialect => {
  it.skipIf(dialect === "sqlite")(
    "decides on what another connection committed before the lock",
    async () => {
      const { collections, ownCollections } = (await boot(dialect)).services;
      const made = await handle().nextly.create({
        collection: ROWS,
        data: { title: "committed" },
        overrideAccess: true,
      });
      const row = String(made.item.id);

      // Registered here, outside A's transaction, so B's write runs in this
      // flow rather than joining A's, and commits on a connection of its own.
      let release!: () => void;
      const gate = new Promise<void>(resolve => (release = resolve));
      const bCommits = gate.then(() =>
        handle().nextly.update({
          collection: ROWS,
          id: row,
          data: { title: "B's", _overwrite: true },
          overrideAccess: true,
        })
      );

      const seen = await collections.withTransaction(async tx => {
        // A's first read: a plain core read on the transaction, which is
        // where InnoDB's REPEATABLE READ takes the transaction's snapshot.
        const before = await ownCollections.findEntryByIdInTransaction(
          tx,
          ROWS,
          row,
          { lock: "none" }
        );
        release();
        await bCommits;
        // The row lock, which reads the latest commit on every level.
        const locked = await ownCollections.findEntryByIdInTransaction(
          tx,
          ROWS,
          row,
          { lock: "update" }
        );
        // The decision: a plain read, made while A holds the lock.
        const decidedOn = await ownCollections.findEntryByIdInTransaction(
          tx,
          ROWS,
          row,
          { lock: "none" }
        );
        await collections.updateEntryInTransaction(
          tx,
          ROWS,
          row,
          { title: `${String(decidedOn.title)}, then A's`, _overwrite: true },
          { as: "system" }
        );
        return {
          before: before.title,
          locked: locked.title,
          decidedOn: decidedOn.title,
        };
      });

      // B did commit before A locked the row, as the lock's own read shows.
      expect(seen.before).toBe("committed");
      expect(seen.locked).toBe("B's");
      // The plain read A decided on saw that commit too.
      expect(seen.decidedOn).toBe("B's");
      // So A's write built on B's rather than overwriting it.
      const stored = await handle().nextly.findByID({
        collection: ROWS,
        id: row,
      });
      expect(stored?.title).toBe("B's, then A's");
    }
  );
});
