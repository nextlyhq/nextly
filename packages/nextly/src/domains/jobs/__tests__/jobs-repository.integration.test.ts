/**
 * The job store against a REAL database.
 *
 * Three things only an integration test can establish, all of them about
 * behaviour the database owns rather than the code.
 *
 * First, that the table exists at all: it reaches a database through six
 * separate registries, and a miss in any one of them still leaves every unit
 * test passing. Booting a real instance and writing to it is what proves the
 * wiring.
 *
 * Second, that duplicate suppression is a CONSTRAINT. `enqueue` deliberately
 * does not read-then-write — two writers can interleave between the read and
 * the write and both be told they won, which is a defect already filed against
 * the Direct API. The rule is only real if the second INSERT is refused, and
 * only a real index refuses it.
 *
 * Third, that the lease actually excludes. A claim that looks exclusive in a
 * unit test with a mocked transaction proves nothing about two runners racing
 * on a real one.
 *
 * Runs against whichever dialect the integration run configures; CI covers
 * SQLite, Postgres and MySQL.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { JobsRepository } from "../jobs-repository";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: "posts",
        status: true,
        fields: [text({ name: "title" })],
      }),
    ],
  });
  return current;
}

const NOW = new Date("2026-01-01T00:00:00.000Z");

describe.each(getConfiguredTestDialects())("JobsRepository (%s)", dialect => {
  it("stores a job and reads it back as due", async () => {
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);

    const { id, deduped } = await repo.enqueue({
      slug: "test:noop",
      input: { hello: "world" },
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });

    expect(deduped).toBe(false);
    const due = await repo.findDue({ now: NOW, limit: 10 });
    expect(due.map(j => j.id)).toEqual([id]);
    expect(due[0]!.slug).toBe("test:noop");
  });

  it("does not report a job whose runAt is still in the future", async () => {
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    await repo.enqueue({
      slug: "test:later",
      input: {},
      runAt: new Date(NOW.getTime() + 60_000),
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });
    expect(await repo.findDue({ now: NOW, limit: 10 })).toEqual([]);
  });

  it("refuses a duplicate dedupe key AT THE DATABASE, and returns the row that won", async () => {
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);

    const first = await repo.enqueue({
      slug: "releases:apply",
      input: { releaseId: "r1" },
      runAt: null,
      runAsUserId: null,
      dedupeKey: "release:r1",
      now: NOW,
    });
    const second = await repo.enqueue({
      slug: "releases:apply",
      input: { releaseId: "r1" },
      runAt: null,
      runAsUserId: null,
      dedupeKey: "release:r1",
      now: NOW,
    });

    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    // The SAME row, not a second one that happens to look alike.
    expect(second.id).toBe(first.id);
    expect(await repo.findDue({ now: NOW, limit: 10 })).toHaveLength(1);
  });

  it("still admits many jobs that name NO dedupe key", async () => {
    // The other half of the nullable-unique rule, and the reason it must be
    // asserted separately: making `dedupe_key` NOT NULL would make the test
    // above pass and silently collapse every un-deduplicated job into one.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    for (const n of [1, 2, 3]) {
      await repo.enqueue({
        slug: `test:${n}`,
        input: {},
        runAt: null,
        runAsUserId: null,
        dedupeKey: null,
        now: NOW,
      });
    }
    expect(await repo.findDue({ now: NOW, limit: 10 })).toHaveLength(3);
  });

  it("lets only ONE of two concurrent runners claim a job", async () => {
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const { id } = await repo.enqueue({
      slug: "test:noop",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });

    const [a, b] = await Promise.all([
      repo.claim(id, "runner-a", NOW, 30_000),
      repo.claim(id, "runner-b", NOW, 30_000),
    ]);

    expect([a, b].filter(row => row !== null)).toHaveLength(1);
  });

  it("refuses to record an outcome once the lease has been reclaimed", async () => {
    // The fence. Runner A is slow, its lease expires, runner B takes the job
    // over. A must NOT be able to write its stale outcome across B's work.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const { id } = await repo.enqueue({
      slug: "test:noop",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });

    const claimed = await repo.claim(id, "runner-a", NOW, 1);
    expect(claimed).not.toBeNull();

    const later = new Date(NOW.getTime() + 10_000);
    const reclaimed = await repo.claim(id, "runner-b", later, 30_000);
    expect(reclaimed).not.toBeNull();

    const wrote = await repo.finalize({
      id,
      runnerId: "runner-a",
      outcome: "done",
      nextAttemptAt: null,
      lastError: null,
      now: later,
    });
    expect(wrote).toBe(false);

    // And the row still belongs to B, not to A's stale "done".
    const stillHeld = await repo.findDue({ now: later, limit: 10 });
    expect(stillHeld).toEqual([]);
  });

  it("lets the CURRENT lease holder record its outcome", async () => {
    // The positive control for the fence above: if `finalize` returned false
    // for everyone, the previous test would pass while the runner could never
    // record anything at all.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const { id } = await repo.enqueue({
      slug: "test:noop",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });
    await repo.claim(id, "runner-a", NOW, 30_000);

    const wrote = await repo.finalize({
      id,
      runnerId: "runner-a",
      outcome: "done",
      nextAttemptAt: null,
      lastError: null,
      now: NOW,
    });
    expect(wrote).toBe(true);
  });

  it("does not let older not-yet-due rows crowd a runnable one out of the page", async () => {
    // The head-of-line failure. If the due predicate is applied AFTER the
    // database limits the page, a page filled with future-scheduled rows comes
    // back, is filtered to nothing, and the runnable row behind them is never
    // reached — on this pass or any later one, because the same rows fill the
    // page every time.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);

    for (let n = 0; n < 5; n++) {
      await repo.enqueue({
        slug: "test:future",
        input: {},
        runAt: new Date(NOW.getTime() + 3_600_000),
        runAsUserId: null,
        dedupeKey: null,
        now: new Date(NOW.getTime() - 10_000 + n),
      });
    }
    const { id: runnable } = await repo.enqueue({
      slug: "test:now",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });

    const due = await repo.findDue({ now: NOW, limit: 5 });
    expect(due.map(j => j.id)).toContain(runnable);
  });

  it("does not report a job another runner currently holds", async () => {
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const { id } = await repo.enqueue({
      slug: "test:noop",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });
    await repo.claim(id, "runner-a", NOW, 30_000);
    expect(await repo.findDue({ now: NOW, limit: 10 })).toEqual([]);
  });

  it("frees a dedupe key once its job reaches a terminal state", async () => {
    // Recurring work with a stable logical key — "apply release r1", a nightly
    // sweep — must be enqueueable again after the previous run finished.
    // Holding the key forever means the SECOND request is silently reported as
    // a duplicate of a job that has already been and gone.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);

    const first = await repo.enqueue({
      slug: "releases:apply",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: "release:r1",
      now: NOW,
    });
    await repo.claim(first.id, "runner-a", NOW, 30_000);
    await repo.finalize({
      id: first.id,
      runnerId: "runner-a",
      outcome: "done",
      nextAttemptAt: null,
      lastError: null,
      now: NOW,
    });

    const second = await repo.enqueue({
      slug: "releases:apply",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: "release:r1",
      now: NOW,
    });
    expect(second.deduped).toBe(false);
    expect(second.id).not.toBe(first.id);
  });

  it("removes finished rows older than the window, and only finished ones", async () => {
    // Without this the table grows forever: a recurring workload writes one row
    // per run and every finished row keeps its input and its error.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const old = new Date(NOW.getTime() - 30 * 24 * 3_600_000);

    const done = await repo.enqueue({
      slug: "a",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: old,
    });
    await repo.claim(done.id, "r", old, 1_000);
    await repo.finalize({
      id: done.id,
      runnerId: "r",
      outcome: "done",
      nextAttemptAt: null,
      lastError: null,
      now: old,
    });

    // Outstanding work of the same age must survive: it is not history.
    await repo.enqueue({
      slug: "b",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: old,
    });

    const removed = await repo.pruneTerminal(
      new Date(NOW.getTime() - 7 * 24 * 3_600_000),
      100
    );
    expect(removed).toBe(1);
    expect(
      (await repo.findDue({ now: NOW, limit: 10 })).map(j => j.slug)
    ).toEqual(["b"]);
  });

  it("marks a running job's cancel only for the runner holding its live lease, and once", async () => {
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const { id } = await repo.enqueue({
      slug: "m",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });
    await repo.claim(id, "holder", NOW, 30_000);
    const mark = (
      runnerId: string,
      now: Date,
      readPersonActions: string | null = null
    ) =>
      repo.requestCancel({
        id,
        runnerId,
        personActions: "[]",
        readPersonActions,
        now,
      });

    // Another runner's name, or a lease that lapsed, marks nothing.
    expect(await mark("someone-else", NOW)).toBe(false);
    expect(await mark("holder", new Date(NOW.getTime() + 60_000))).toBe(false);
    expect((await repo.findById(id))?.cancelRequestedAt).toBeNull();
    // The holder's live lease: marked, and only once.
    expect(await mark("holder", NOW)).toBe(true);
    const marked = (await repo.findById(id))?.cancelRequestedAt;
    expect(marked).not.toBeNull();
    // A repeat against the history as it now stands, later but inside the
    // lease: only the mark already set can refuse it, and the mark keeps
    // its first time.
    expect(await mark("holder", new Date(NOW.getTime() + 1_000), "[]")).toBe(
      false
    );
    expect((await repo.findById(id))?.cancelRequestedAt).toEqual(marked);
  });

  it("keeps a failed job retried between the batch's read and its delete", async () => {
    // The batch is read, then a person retries one of its jobs, then the
    // delete runs: the retried job is outstanding work again and must stay.
    const app = await boot(dialect);
    const plain = new JobsRepository(app.adapter);
    const old = new Date(NOW.getTime() - 30 * 24 * 3_600_000);
    const { id } = await plain.enqueue({
      slug: "r",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: old,
    });
    await plain.claim(id, "r", old, 1_000);
    await plain.finalize({
      id,
      runnerId: "r",
      outcome: "failed",
      nextAttemptAt: null,
      lastError: "down",
      now: old,
    });
    // The retry's own write stamps `updated_at` with its instant, so the
    // window below is set past it: only the state can keep the job.
    const retriedAt = new Date(NOW.getTime() - 24 * 3_600_000);
    let retried = false;
    const db = new Proxy(app.adapter, {
      get(target, prop, receiver) {
        if (prop === "delete") {
          return async (...args: Parameters<typeof target.delete>) => {
            if (!retried) {
              retried = true;
              expect(
                await plain.requeueFailed({
                  id,
                  dedupeKey: null,
                  personActions: "[]",
                  readPersonActions: null,
                  now: retriedAt,
                })
              ).toBe("requeued");
            }
            return target.delete(...args);
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const removed = await new JobsRepository(db).pruneTerminal(NOW, 100);
    // The control: the delete ran, after the retry, over a batch that held
    // the job.
    expect(retried).toBe(true);
    expect(removed).toBe(0);
    expect((await plain.findById(id))?.state).toBe("pending");
  });

  it("removes a cancelled row on the same window as a finished one, and keeps a recent one", async () => {
    // A cancelled job is kept as a record, not forever: pruned like a finished
    // one. The recent one is the control: a prune removing every cancelled row
    // would satisfy the first half while deleting one cancelled a minute ago.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const old = new Date(NOW.getTime() - 30 * 24 * 3_600_000);
    // Both queued long ago, so only when each was cancelled tells them
    // apart: retention starts at the cancel, not at the queueing.
    const cancelAt = async (at: Date) => {
      const { id } = await repo.enqueue({
        slug: "c",
        input: {},
        runAt: null,
        runAsUserId: null,
        dedupeKey: null,
        now: old,
      });
      expect(
        await repo.cancelNotRunning({
          id,
          from: "pending",
          personActions: "[]",
          readPersonActions: null,
          now: at,
        })
      ).toBe(true);
      return id;
    };
    const stale = await cancelAt(old);
    const fresh = await cancelAt(NOW);

    const removed = await repo.pruneTerminal(
      new Date(NOW.getTime() - 7 * 24 * 3_600_000),
      100
    );
    expect(removed).toBe(1);
    expect(await repo.findById(stale)).toBeNull();
    expect((await repo.findById(fresh))?.state).toBe("cancelled");
  });

  it("keeps a finished row that is still inside the window", async () => {
    // The control: a prune that removed everything terminal would satisfy the
    // case above while deleting a job that finished a minute ago.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const recent = await repo.enqueue({
      slug: "a",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: null,
      now: NOW,
    });
    await repo.claim(recent.id, "r", NOW, 1_000);
    await repo.finalize({
      id: recent.id,
      runnerId: "r",
      outcome: "done",
      nextAttemptAt: null,
      lastError: null,
      now: NOW,
    });

    expect(
      await repo.pruneTerminal(
        new Date(NOW.getTime() - 7 * 24 * 3_600_000),
        100
      )
    ).toBe(0);
  });

  it("still refuses a duplicate while the first job is STILL ACTIVE", async () => {
    // The control for the case above: releasing the key on completion must not
    // become releasing it always, or duplicate suppression stops working at all.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    await repo.enqueue({
      slug: "releases:apply",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: "release:r2",
      now: NOW,
    });
    const again = await repo.enqueue({
      slug: "releases:apply",
      input: {},
      runAt: null,
      runAsUserId: null,
      dedupeKey: "release:r2",
      now: NOW,
    });
    expect(again.deduped).toBe(true);
  });

  it("says which job no runner holds, and withdraws only that one", async () => {
    // Work done another way first withdraws its job; a runner already holding
    // one finishes it, so its outcome is still recorded.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const job = () =>
      repo.enqueue({
        slug: "test:noop",
        input: {},
        runAt: null,
        runAsUserId: null,
        dedupeKey: null,
        now: NOW,
      });
    const free = await job();
    const held = await job();
    const finished = await job();
    expect(await repo.claim(held.id, "runner-a", NOW, 30_000)).not.toBeNull();
    expect(
      await repo.claim(finished.id, "runner-b", NOW, 30_000)
    ).not.toBeNull();
    expect(
      await repo.finalize({
        id: finished.id,
        runnerId: "runner-b",
        outcome: "done",
        nextAttemptAt: null,
        lastError: null,
        now: NOW,
      })
    ).toBe(true);

    // Asked first: only the free one is still waiting.
    expect(await repo.isUnclaimed(free.id)).toBe(true);
    expect(await repo.isUnclaimed(held.id)).toBe(false);
    expect(await repo.isUnclaimed(finished.id)).toBe(false);

    expect(await repo.withdrawUnclaimed(free.id)).toBe(true);
    expect(await repo.isUnclaimed(free.id)).toBe(false);
    expect(await repo.withdrawUnclaimed(held.id)).toBe(false);
    expect(await repo.withdrawUnclaimed(finished.id)).toBe(false);

    const left = await app.adapter.select<{ id: string }>("nextly_jobs", {
      columns: ["id"],
    });
    expect(left.map(row => row.id).sort()).toEqual(
      [held.id, finished.id].sort()
    );
  });

  it("withdraws the waiting jobs that hold any of the given keys, and only those", async () => {
    // A chain of work under known keys, confirmed another way: the links still
    // waiting go, one a runner holds stays, and a job under another key stays.
    const app = await boot(dialect);
    const repo = new JobsRepository(app.adapter);
    const keyed = (dedupeKey: string) =>
      repo.enqueue({
        slug: "test:noop",
        input: {},
        runAt: null,
        runAsUserId: null,
        dedupeKey,
        now: NOW,
      });
    const waiting = await keyed("chain:0");
    const held = await keyed("chain:1");
    const other = await keyed("elsewhere:0");
    expect(await repo.claim(held.id, "runner-a", NOW, 30_000)).not.toBeNull();

    expect(
      await repo.withdrawUnclaimedByDedupeKeys([
        "chain:0",
        "chain:1",
        "chain:2",
      ])
    ).toBe(1);
    expect(await repo.withdrawUnclaimedByDedupeKeys([])).toBe(0);

    const left = await app.adapter.select<{ id: string }>("nextly_jobs", {
      columns: ["id"],
    });
    expect(left.map(row => row.id).sort()).toEqual([held.id, other.id].sort());
    expect(left.map(row => row.id)).not.toContain(waiting.id);
  });
});
