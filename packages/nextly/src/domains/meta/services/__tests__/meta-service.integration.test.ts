// `nextly_meta`'s conditional writes against a real database, with the
// object values callers claim with. A compare-and-set that never matches an
// object on one dialect turns every claim built on it into a refusal there.

import { afterEach, describe, expect, it } from "vitest";

import { generateSqliteCoreTableStatements } from "../../../../database/sqlite-core-tables";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { readMetaEntryOn, type MetaService } from "../meta-service";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function meta(dialect: TestDialect): Promise<MetaService> {
  current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  if (dialect === "sqlite") {
    for (const statement of generateSqliteCoreTableStatements()) {
      await current.adapter.executeQuery(statement);
    }
  }
  return current.getService("metaService") as unknown as MetaService;
}

describe.each(getConfiguredTestDialects())(
  "nextly_meta conditional writes (%s)",
  (dialect: TestDialect) => {
    it("moves an object value only from the value it holds", async () => {
      const m = await meta(dialect);
      const first = { digest: "abc", createdAt: 1, printed: false };
      await m.insertIfAbsent("probe.cas", first);

      expect(
        await m.compareAndSet(
          "probe.cas",
          { ...first, printed: true },
          { stale: true }
        )
      ).toBe(false);
      expect(
        await m.compareAndSet("probe.cas", first, { ...first, printed: true })
      ).toBe(true);
      expect(await m.get("probe.cas")).toEqual({ ...first, printed: true });
    });

    it("stores a key in one statement, whether or not it exists", async () => {
      const m = await meta(dialect);
      await m.upsert("probe.upsert", { n: 1 });
      expect(await m.get("probe.upsert")).toEqual({ n: 1 });
      await m.upsert("probe.upsert", { n: 2 });
      expect(await m.get("probe.upsert")).toEqual({ n: 2 });
    });

    it("lands a write of a new key another transaction is inserting, once that one commits", async () => {
      const m = await meta(dialect);
      const adapter = current?.adapter;
      if (adapter === undefined) throw new Error("no harness");
      // The second writer is another request: started outside the first's
      // transaction, and let go once that transaction's insert is made.
      let go: () => void = () => undefined;
      const started = new Promise<void>(resolve => {
        go = resolve;
      });
      const later = started.then(() =>
        m.upsert("probe.race", { by: "second" })
      );
      await adapter.transaction(async tx => {
        await m.insertIfAbsent("probe.race", { by: "first" }, tx.getDrizzle());
        // Sent while the insert is uncommitted. On PostgreSQL and MySQL it
        // waits on the key's lock: a read-then-insert would find no row,
        // then fail on the key once the first commits.
        go();
        await new Promise(resolve => setTimeout(resolve, 200));
      });
      await later;
      expect(await m.get("probe.race")).toEqual({ by: "second" });
    });

    // A caller holding a Drizzle handle and no adapter reads a key through the same read the
    // service makes: a value, an absent key and a stored null answer alike on both.
    it("reads a key on a bare handle exactly as the service reads it", async () => {
      const m = await meta(dialect);
      await m.set("probe.read.object", { by: "first", n: 1 });
      await m.set("probe.read.null", null);
      const db = current!.adapter.getDrizzle();
      for (const key of [
        "probe.read.object",
        "probe.read.null",
        "probe.read.absent",
      ]) {
        expect(await readMetaEntryOn(db, dialect, key)).toEqual(
          await m.getEntry(key)
        );
      }
      expect(await readMetaEntryOn(db, dialect, "probe.read.object")).toEqual({
        present: true,
        value: { by: "first", n: 1 },
      });
      expect(await readMetaEntryOn(db, dialect, "probe.read.absent")).toEqual({
        present: false,
      });
    });
  }
);
