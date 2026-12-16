/**
 * Two carried runs set aside at the same moment, each in its own
 * transaction, against a real database: both commit.
 *
 * Their keys sit next to each other in `nextly_meta`, in one gap. A locked
 * read of a key that is not there takes a gap lock on MySQL under repeatable
 * read; two transactions both holding the gap and then both inserting into it
 * deadlock, and MySQL rolls the loser back whole. The set-aside writes its
 * key first and locks only the row that then exists, so neither waits on the
 * other. The two transactions are held together after each one's read, so
 * both have read before either writes, the order the deadlock needs.
 *
 * On PostgreSQL and SQLite no gap is locked; the case runs there too, as the
 * control that the two set-asides land.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ActivityWriteDb } from "../../../services/dashboard/activity-log-service";
import { MetaService } from "../../meta/services/meta-service";
import {
  openSystemRun,
  setAsideSystemRun,
  systemRunTargetFor,
  type SystemRun,
} from "../system-run";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  return current;
}

/** A carried job run, with one write counted. */
async function changedRun(t: TestNextly, id: string): Promise<SystemRun> {
  const target = systemRunTargetFor(t.adapter);
  if (target === undefined) throw new Error("the harness holds no run");
  const run = await openSystemRun(
    { kind: "job", id, title: "test:job", actor: { kind: "system" } },
    target,
    { marker: "carried" }
  );
  run.count("created", "posts");
  return run;
}

/**
 * Hold every caller of `nextly_meta`'s read until `parties` have read, or a
 * second has passed (on SQLite the second transaction waits for the first,
 * so it never arrives while the first is held).
 */
function holdReadsTogether(parties: number): void {
  const read = MetaService.prototype.getEntry;
  let arrived = 0;
  let release: () => void = () => undefined;
  const together = new Promise<void>(resolve => {
    release = resolve;
  });
  vi.spyOn(MetaService.prototype, "getEntry").mockImplementation(
    async function (this: MetaService, ...args) {
      const entry = await read.apply(this, args);
      arrived += 1;
      if (arrived >= parties) release();
      await Promise.race([
        together,
        new Promise(resolve => setTimeout(resolve, 1_000)),
      ]);
      return entry;
    } as typeof read
  );
}

describe.each(getConfiguredTestDialects())(
  "carried runs set aside at once (%s)",
  dialect => {
    it("commits two set-asides whose keys share a gap, neither deadlocking", async () => {
      const t = await boot(dialect);
      const first = await changedRun(t, "gap-run-1");
      const second = await changedRun(t, "gap-run-2");
      holdReadsTogether(2);

      const setAside = (run: SystemRun) =>
        t.adapter.transaction(async tx =>
          setAsideSystemRun(run, { tx: tx.getDrizzle<ActivityWriteDb>() })
        );
      const outcomes = await Promise.allSettled([
        setAside(first),
        setAside(second),
      ]);

      expect(outcomes.map(outcome => outcome.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
      vi.restoreAllMocks();
      const meta = t.getService("metaService");
      for (const id of ["gap-run-1", "gap-run-2"]) {
        expect(await meta.get(`activity.run.${id}`)).toMatchObject({
          id,
          counts: { created: { posts: 1 } },
        });
      }
    });
  }
);
