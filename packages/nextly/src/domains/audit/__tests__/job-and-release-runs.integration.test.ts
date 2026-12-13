/**
 * A background job and a scheduled release are each recorded as one row, on
 * every configured dialect.
 *
 * - A job that writes 500 entries is one `background-jobs` row, the person it
 *   runs as behind it, with the counts, and no row per entry.
 * - A job whose first attempt fails and is retried is still one row, its
 *   counts every attempt's; a job that fails for good is one row, `failed`,
 *   with the attempts it took and a code, never the error's text; a job a
 *   claim finds cancelled, or one cancelled between its claim and its
 *   handler, is one row, `cancelled`.
 * - The row is written in the transaction that ends the job, in a savepoint:
 *   a row the database refuses is logged as lost, with the job's id and the
 *   failure's code, and the job still ends; it is never run again for it. A
 *   release whose row is refused still publishes or stops. What a retried
 *   attempt kept for the row is cleared with it.
 * - A job deleted while it waited for a retry keeps its counts until their
 *   lease runs out; then one start records it as stopped and removes them.
 * - A sweep gets no row.
 * - A due release publishing its documents is one `content-releases` row,
 *   recorded as the release for the person who last scheduled it, with the
 *   counts; each document keeps its own History event, and gets no activity
 *   row of its own.
 * - A release applied over two passes is one row when it settles, counting
 *   both; a release stopped because it can never run is one row, `failed`,
 *   with why.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  getNextlyLogger,
  setNextlyLogger,
} from "../../../observability/logger";
import { CONTENT_EVENTS_TABLE } from "../../../schemas/content-events";
import { createJobContentApi } from "../../jobs/job-content-api";
import { JobRegistry, defineJob } from "../../jobs/job-registry";
import { JobsRepository } from "../../jobs/jobs-repository";
import { runJobNow, runJobsPass, runSweepNow } from "../../jobs/jobs-runner";
import { applyDueReleases } from "../../releases/apply-due-releases";
import { createReleaseMutations } from "../../releases/release-mutations";
import { createReleasesDrainJob } from "../../releases/releases-drain-job";
import { ReleasesRepository } from "../../releases/releases-repository";
import {
  ANY_EDITABLE_STATE,
  lockServerOf,
} from "../../releases/__tests__/helpers/release-writes";
import { RELEASE_SCHEDULABLE_FROM } from "../../../schemas/releases/types";
import { recordStoppedRuns, systemRunTargetFor } from "../system-run";

/** An `activity_log` row as read back. */
interface ActivityRow {
  actorType: string | null;
  userId: string;
  action: string;
  collection: string;
  entryId: string | null;
  entryTitle: string | null;
  metadata: string | null;
}

const PERSON = { id: "job-person", name: "Ada Job", email: "ada@job.test" };
const POSTS = "posts";
const ENTRIES = 500;
const NOW = new Date("2026-01-01T00:00:00.000Z");
/** Past every retry's backoff, so a retried job is due again. */
const LATER = new Date("2026-01-08T00:00:00.000Z");
/** A real pause between two goes of a run, longer than either takes. */
const WAIT_BETWEEN_GOES_MS = 1_500;

let current: TestNextly | undefined;

const savedLogger = getNextlyLogger();

afterEach(async () => {
  vi.restoreAllMocks();
  setNextlyLogger(savedLogger);
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: () => true,
          unpublish: () => true,
        },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  current = t;
  return t;
}

async function rows(t: TestNextly): Promise<ActivityRow[]> {
  return t.adapter.select<ActivityRow>("activity_log");
}

function runRows(all: ActivityRow[]): ActivityRow[] {
  return all.filter(row => row.action === "run");
}

function factsOf(row: ActivityRow): Record<string, unknown> {
  return row.metadata === null
    ? {}
    : (JSON.parse(row.metadata) as Record<string, unknown>);
}

/** One post, written as `person` would write it, so it is recorded as theirs. */
async function writeAs(
  t: TestNextly,
  person: { id: string; email: string },
  title: string
): Promise<string> {
  const created = await t.getService("collectionsHandler").createEntry(
    {
      collectionName: POSTS,
      overrideAccess: true,
      user: { id: person.id, email: person.email },
      actor: { type: "user", id: person.id },
    },
    { title, status: "draft" }
  );
  const id = (created.data as { id?: string } | undefined)?.id;
  if (typeof id !== "string") throw new Error("no id from create");
  return id;
}

/** A job queued to run as the person, or as nobody. */
async function enqueue(
  t: TestNextly,
  slug: string,
  runAsUserId: string | null
): Promise<string> {
  const { id } = await new JobsRepository(t.adapter).enqueue({
    slug,
    input: {},
    runAt: null,
    runAsUserId,
    dedupeKey: null,
    now: NOW,
  });
  return id;
}

async function addPerson(t: TestNextly): Promise<void> {
  await t.adapter.insert("users", {
    id: PERSON.id,
    name: PERSON.name,
    email: PERSON.email,
    is_active: true,
  });
}

/**
 * Make every activity insert fail in the database itself: the insert names a
 * column the table no longer has, so the statement is refused by the server
 * rather than by code before any SQL runs.
 *
 * PostgreSQL is the dialect these cases prove the savepoint on: a refused
 * statement puts its transaction in the aborted state, and only the rollback
 * to the savepoint lets the end commit. MySQL rolls back just the statement,
 * and SQLite refuses it as it is prepared, so there the cases hold with or
 * without the savepoint; they show the end commits and the loss is logged.
 */
async function breakActivityInserts(t: TestNextly): Promise<void> {
  const quote = (name: string) =>
    t.adapter.getCapabilities().dialect === "mysql"
      ? `\`${name}\``
      : `"${name}"`;
  await t.adapter.executeQuery(
    `ALTER TABLE ${quote("activity_log")} DROP COLUMN ${quote("entry_title")}`
  );
}

/** Every error the Nextly logger is given from now on, this test's alone. */
function captureErrors(): object[] {
  const errors: object[] = [];
  setNextlyLogger({
    error: payload => errors.push(payload),
    warn: () => {},
    info: () => {},
    debug: () => {},
  });
  return errors;
}

/** The logged losses of a run's row. */
function lostRows(errors: object[]): object[] {
  return errors.filter(
    error => (error as { kind?: unknown }).kind === "system-run-row-lost"
  );
}

/** A logged loss names the failure by its code, never by the database's text. */
/** The code each server refuses an insert naming a missing column with. */
const MISSING_COLUMN: Record<TestDialect, string> = {
  postgresql: "42703",
  mysql: "ER_BAD_FIELD_ERROR",
  sqlite: "SQLITE_ERROR",
};

/**
 * A logged loss names the failure by the database's own code for it, never
 * by the database's text.
 */
function expectCodeOnly(errors: object[], dialect: TestDialect): void {
  const lost = lostRows(errors);
  expect(lost.length).toBeGreaterThan(0);
  for (const error of lost) {
    expect((error as { code?: unknown }).code).toBe(MISSING_COLUMN[dialect]);
    expect(JSON.stringify(error)).not.toContain("entry_title");
  }
}

/**
 * Who a job runs as, read as the runner reads it, with a person's Cancel of
 * job `id` landing during the read: after the claim, before the handler.
 */
function cancelledWhileStarting(t: TestNextly, id: string) {
  return {
    findUser: async (userId: string) => {
      await t.adapter.update(
        "nextly_jobs",
        { cancel_requested_at: new Date() },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      return { id: userId, isActive: true };
    },
    listRoleSlugs: async () => [],
  };
}

/** A job type whose first attempt writes a post and fails, to be retried. */
function flakyRegistry(t: TestNextly, slug: string): JobRegistry {
  const registry = new JobRegistry();
  registry.register(
    defineJob({
      slug,
      retry: { maxAttempts: 3 },
      handler: async () => {
        await writeAs(t, PERSON, "Before the wait");
        throw new Error("no");
      },
    })
  );
  return registry;
}

/** The harness's run target. */
function targetOf(t: TestNextly) {
  const target = systemRunTargetFor(t.adapter);
  if (target === undefined) throw new Error("the harness holds no run");
  return target;
}

/** `days` from now. */
function daysOn(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

/** Move release `id` on, as any change to it does, without changing it. */
async function bumpRevision(t: TestNextly, id: string): Promise<void> {
  const [release] = await new ReleasesRepository(t.adapter).findReleases({
    ids: [id],
  });
  await t.adapter.update(
    "nextly_releases",
    { revision: (release?.revision ?? 0) + 1 },
    { and: [{ column: "id", op: "=", value: id }] }
  );
}

/** The run counts kept in `nextly_meta` for runs not yet ended. */
async function carries(t: TestNextly): Promise<unknown[]> {
  return t.getService("metaService").entriesWithPrefix("activity.run.");
}

describe.each(getConfiguredTestDialects())("job runs (%s)", dialect => {
  it("records a job that writes 500 entries as one row, as the person it runs as, with the counts", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:import",
        handler: async () => {
          for (let n = 0; n < ENTRIES; n += 1) {
            await writeAs(t, PERSON, `Imported ${n}`);
          }
        },
      })
    );
    const id = await enqueue(t, "test:import", PERSON.id);

    expect(await runJobNow(t.adapter, registry, id)).toMatchObject({
      done: 1,
    });

    const all = await rows(t);
    // No row per entry: the job's row is the only one.
    expect(all).toHaveLength(1);
    const [row] = all;
    expect(row).toMatchObject({
      action: "run",
      collection: "background-jobs",
      actorType: "automation",
      userId: PERSON.id,
      entryId: id,
      entryTitle: "test:import",
    });
    expect(factsOf(row)).toMatchObject({
      run: "job",
      outcome: "finished",
      attempts: 1,
      counts: { created: ENTRIES },
      collections: { posts: { created: ENTRIES } },
    });
    expect((await t.nextly.count({ collection: POSTS })).total).toBe(ENTRIES);
  }, 300_000);

  it("records a job whose first attempt failed and was retried as one row, its counts both attempts'", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:flaky",
        retry: { maxAttempts: 3 },
        handler: async (_input, context) => {
          if (context.attempt === 1) {
            await writeAs(t, PERSON, "First 1");
            await writeAs(t, PERSON, "First 2");
            throw new Error("the remote service said no at secret.example");
          }
          for (let n = 0; n < 3; n += 1) {
            await writeAs(t, PERSON, `Second ${n}`);
          }
        },
      })
    );
    const id = await enqueue(t, "test:flaky", null);

    const beforeFirst = Date.now();
    expect(
      await runJobNow(t.adapter, registry, id, { now: () => NOW })
    ).toMatchObject({ retried: 1 });
    const afterFirst = Date.now();
    // The attempt that will be retried writes nothing yet.
    expect(runRows(await rows(t))).toEqual([]);

    // A real wait between the attempts, as a backoff is: the row's duration
    // is the attempts' working time, not the wait.
    await new Promise(resolve => setTimeout(resolve, WAIT_BETWEEN_GOES_MS));
    const beforeSecond = Date.now();
    expect(
      await runJobNow(t.adapter, registry, id, { now: () => LATER })
    ).toMatchObject({ done: 1 });
    const afterSecond = Date.now();

    const all = await rows(t);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      collection: "background-jobs",
      actorType: "system",
      userId: "system",
      entryId: id,
    });
    expect(factsOf(all[0])).toMatchObject({
      outcome: "finished",
      attempts: 2,
      counts: { created: 5 },
      collections: { posts: { created: 5 } },
    });
    // The first attempt's start: the run spans both.
    const startedAt = Date.parse(String(factsOf(all[0]).startedAt));
    expect(startedAt).toBeGreaterThanOrEqual(beforeFirst);
    expect(startedAt).toBeLessThanOrEqual(afterFirst);
    // Its duration is both attempts' work, summed, and not the wait.
    const durationMs = Number(factsOf(all[0]).durationMs);
    expect(durationMs).toBeLessThanOrEqual(
      afterFirst - beforeFirst + (afterSecond - beforeSecond)
    );
    expect(durationMs).toBeLessThan(WAIT_BETWEEN_GOES_MS);
    // Nothing kept for it is left behind.
    expect(
      await t.getService("metaService").entriesWithPrefix("activity.run.")
    ).toEqual([]);
  }, 120_000);

  it("records a job that fails for good as one row, failed, with its attempts and a code but no message", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:broken",
        retry: { maxAttempts: 2 },
        handler: async () => {
          await writeAs(t, PERSON, "Half done");
          throw new TypeError("password=hunter2 at db.internal");
        },
      })
    );
    const id = await enqueue(t, "test:broken", null);

    await runJobNow(t.adapter, registry, id, { now: () => NOW });
    expect(runRows(await rows(t))).toEqual([]);
    expect(
      await runJobNow(t.adapter, registry, id, { now: () => LATER })
    ).toMatchObject({ failed: 1 });

    const all = runRows(await rows(t));
    expect(all).toHaveLength(1);
    expect(factsOf(all[0])).toMatchObject({
      outcome: "failed",
      attempts: 2,
      failedReason: "TypeError",
      counts: { created: 2 },
    });
    expect(all[0].metadata).not.toContain("hunter2");
    expect(all[0].metadata).not.toContain("db.internal");
  }, 120_000);

  it("records a job a claim finds cancelled as one row, cancelled", async () => {
    const t = await boot(dialect);
    const registry = new JobRegistry();
    registry.register(
      defineJob({ slug: "test:stopped", handler: async () => undefined })
    );
    const id = await enqueue(t, "test:stopped", null);
    // A person cancelled it while an attempt ran, and that runner stopped:
    // its lease lapsed with the cancel mark set.
    await t.adapter.update(
      "nextly_jobs",
      {
        attempt_count: 1,
        cancel_requested_at: NOW,
        locked_by: "gone-runner",
        locked_until: NOW,
      },
      { and: [{ column: "id", op: "=", value: id }] }
    );

    expect(
      await runJobNow(t.adapter, registry, id, { now: () => LATER })
    ).toMatchObject({ cancelled: 1 });

    const all = runRows(await rows(t));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      collection: "background-jobs",
      entryId: id,
      actorType: "system",
    });
    expect(factsOf(all[0])).toMatchObject({
      outcome: "cancelled",
      attempts: 1,
    });
  });

  it("records a job cancelled after its claim and before its handler started as one row, cancelled", async () => {
    const t = await boot(dialect);
    let ran = 0;
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:late-cancel",
        handler: async () => {
          ran += 1;
        },
      })
    );
    const id = await enqueue(t, "test:late-cancel", PERSON.id);

    // The runner's own path: a person's cancel lands while it resolves who
    // the job runs as, after the claim and before the handler.
    expect(
      await runJobNow(t.adapter, registry, id, {
        now: () => NOW,
        runAs: cancelledWhileStarting(t, id),
      })
    ).toMatchObject({ cancelled: 1, claimed: 1 });

    expect(ran).toBe(0);
    const all = runRows(await rows(t));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      collection: "background-jobs",
      entryId: id,
      actorType: "automation",
      userId: PERSON.id,
    });
    expect(factsOf(all[0])).toMatchObject({
      outcome: "cancelled",
      attempts: 0,
    });
    expect((await new JobsRepository(t.adapter).findById(id))?.state).toBe(
      "cancelled"
    );
  });

  it("ends a done job whose row cannot be written, runs it no more, and logs the loss with its id and code", async () => {
    const t = await boot(dialect);
    const registry = new JobRegistry();
    let ran = 0;
    registry.register(
      defineJob({
        slug: "test:once",
        handler: async () => {
          ran += 1;
          await writeAs(t, PERSON, "Sent once");
        },
      })
    );
    const id = await enqueue(t, "test:once", null);
    await breakActivityInserts(t);
    const errors = captureErrors();

    expect(
      await runJobNow(t.adapter, registry, id, { now: () => NOW })
    ).toMatchObject({ done: 1 });

    // The job ended done, its lease released, despite its row.
    const job = await new JobsRepository(t.adapter).findById(id);
    expect(job).toMatchObject({ state: "done", lockedBy: null });
    // The next pass finds nothing of it to run: its handler ran once.
    await runJobsPass(t.adapter, registry, { now: () => LATER });
    expect(ran).toBe(1);
    expect(lostRows(errors)).toEqual([
      expect.objectContaining({ id, outcome: "finished", run: "job" }),
    ]);
    expectCodeOnly(errors, dialect);
  });

  it("ends a job failed for good whose row cannot be written, and clears what its retried attempt kept", async () => {
    const t = await boot(dialect);
    const registry = new JobRegistry();
    let ran = 0;
    registry.register(
      defineJob({
        slug: "test:hopeless",
        retry: { maxAttempts: 2 },
        handler: async () => {
          ran += 1;
          await writeAs(t, PERSON, `Try ${ran}`);
          throw new Error("no");
        },
      })
    );
    const id = await enqueue(t, "test:hopeless", null);
    await runJobNow(t.adapter, registry, id, { now: () => NOW });
    // The first attempt's counts wait for the job's end.
    expect(await carries(t)).toHaveLength(1);
    await breakActivityInserts(t);
    const errors = captureErrors();

    expect(
      await runJobNow(t.adapter, registry, id, { now: () => LATER })
    ).toMatchObject({ failed: 1 });

    expect((await new JobsRepository(t.adapter).findById(id))?.state).toBe(
      "failed"
    );
    // Cleared with the lost row: no start records the ended job as stopped.
    expect(await carries(t)).toEqual([]);
    await runJobsPass(t.adapter, registry, {
      now: () => new Date(LATER.getTime() + 7 * 24 * 60 * 60 * 1000),
    });
    expect(ran).toBe(2);
    expect(lostRows(errors)).toEqual([
      expect.objectContaining({ id, outcome: "failed", run: "job" }),
    ]);
    expectCodeOnly(errors, dialect);
  });

  it("ends a job cancelled before its handler started whose row cannot be written", async () => {
    const t = await boot(dialect);
    const registry = new JobRegistry();
    registry.register(
      defineJob({ slug: "test:late-cancel", handler: async () => undefined })
    );
    const id = await enqueue(t, "test:late-cancel", PERSON.id);
    await breakActivityInserts(t);
    const errors = captureErrors();

    expect(
      await runJobNow(t.adapter, registry, id, {
        now: () => NOW,
        runAs: cancelledWhileStarting(t, id),
      })
    ).toMatchObject({ cancelled: 1 });

    expect(await new JobsRepository(t.adapter).findById(id)).toMatchObject({
      state: "cancelled",
      lockedBy: null,
    });
    expect(lostRows(errors)).toEqual([
      expect.objectContaining({ id, outcome: "cancelled" }),
    ]);
  });

  it("keeps a deleted job's retried counts until their lease, then records them stopped once and removes them", async () => {
    const t = await boot(dialect);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:gone",
        retry: { maxAttempts: 3 },
        handler: async () => {
          await writeAs(t, PERSON, "Before the delete");
          throw new Error("no");
        },
      })
    );
    const id = await enqueue(t, "test:gone", null);
    await runJobNow(t.adapter, registry, id, { now: () => NOW });
    // Deleted (pruned, or withdrawn) while it waited for its next attempt.
    await t.adapter.delete("nextly_jobs", {
      and: [{ column: "id", op: "=", value: id }],
    });
    const target = systemRunTargetFor(t.adapter);
    if (target === undefined) throw new Error("the harness holds no run");

    // Inside the lease, a start leaves it.
    expect(await recordStoppedRuns(target, { now: new Date() })).toBe(0);
    expect(await carries(t)).toHaveLength(1);
    // Past it, one start records it, and the next finds nothing.
    const later = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(await recordStoppedRuns(target, { now: later })).toBe(1);
    expect(await recordStoppedRuns(target, { now: later })).toBe(0);
    expect(await carries(t)).toEqual([]);
    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ entryId: id });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "stopped",
      counts: { created: 1 },
    });
  });

  it("records a job cancelled by a person while it waits for a retry as one row, with what its attempt changed", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = flakyRegistry(t, "test:waiting");
    const id = await enqueue(t, "test:waiting", null);
    await runJobNow(t.adapter, registry, id, { now: () => NOW });
    expect(await carries(t)).toHaveLength(1);

    expect(
      await new JobsRepository(t.adapter).cancelNotRunning({
        id,
        from: "pending",
        personActions: null,
        readPersonActions: null,
        now: NOW,
      })
    ).toBe(true);

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ entryId: id, actorType: "system" });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "cancelled",
      counts: { created: 1 },
    });
    expect(await carries(t)).toEqual([]);
  });

  it("records a job withdrawn while it waits for a retry as one row, and none for one that never ran", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = flakyRegistry(t, "test:waiting");
    const ran = await enqueue(t, "test:waiting", null);
    const never = await enqueue(t, "test:waiting", null);
    await runJobNow(t.adapter, registry, ran, { now: () => NOW });

    const repo = new JobsRepository(t.adapter);
    expect(await repo.withdrawUnclaimed(ran)).toBe(true);
    expect(await repo.withdrawUnclaimed(never)).toBe(true);

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ entryId: ran });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "cancelled",
      counts: { created: 1 },
    });
    expect(await carries(t)).toEqual([]);
  });

  it("cancels a job waiting for a retry whose row cannot be written, and clears what its attempt kept", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = flakyRegistry(t, "test:waiting");
    const id = await enqueue(t, "test:waiting", null);
    await runJobNow(t.adapter, registry, id, { now: () => NOW });
    expect(await carries(t)).toHaveLength(1);
    await breakActivityInserts(t);
    const errors = captureErrors();

    expect(
      await new JobsRepository(t.adapter).cancelNotRunning({
        id,
        from: "pending",
        personActions: null,
        readPersonActions: null,
        now: NOW,
      })
    ).toBe(true);

    expect((await new JobsRepository(t.adapter).findById(id))?.state).toBe(
      "cancelled"
    );
    expect(lostRows(errors)).toEqual([
      expect.objectContaining({ id, outcome: "cancelled", run: "job" }),
    ]);
    expectCodeOnly(errors, dialect);
    expect(await carries(t)).toEqual([]);
  });

  it("records a job whose lease another runner took once, by the runner that ended it", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    let attempt = 0;
    let id = "";
    registry.register(
      defineJob({
        slug: "test:overtaken",
        handler: async () => {
          attempt += 1;
          await writeAs(t, PERSON, `Attempt ${attempt}`);
          if (attempt > 1) return;
          // This runner stalls past its lease: another takes the job and
          // finishes it before this one records anything.
          await t.adapter.update(
            "nextly_jobs",
            { locked_by: null, locked_until: null },
            { and: [{ column: "id", op: "=", value: id }] }
          );
          expect(await runJobNow(t.adapter, registry, id)).toMatchObject({
            done: 1,
          });
        },
      })
    );
    id = await enqueue(t, "test:overtaken", null);

    expect(
      await runJobNow(t.adapter, registry, id, { now: () => NOW })
    ).toMatchObject({ unrecorded: 1 });

    // The ended job's row is the other runner's; the stalled attempt's kept
    // counts are dropped by the next start, never recorded as stopped.
    expect(await recordStoppedRuns(targetOf(t), { now: daysOn(8) })).toBe(0);
    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(factsOf(runs[0])).toMatchObject({ outcome: "finished" });
    expect(await carries(t)).toEqual([]);
  });

  it("records no row for a sweep", async () => {
    const t = await boot(dialect);
    await addPerson(t);
    const registry = new JobRegistry();
    registry.register(
      defineJob({
        slug: "test:sweep",
        sweep: true,
        handler: async () => {
          await writeAs(t, PERSON, "Swept");
        },
      })
    );

    expect(await runSweepNow(t.adapter, registry, "test:sweep")).toMatchObject({
      done: 1,
    });

    // The sweep's write is recorded as it was made, as the person's own row;
    // the sweep itself gets none.
    const all = await rows(t);
    expect(runRows(all)).toEqual([]);
    expect(all.filter(row => row.collection === POSTS)).toHaveLength(1);
  });
});

const CREATOR = "release-creator";
const SCHEDULER = "release-scheduler";
const AUTHOR = "release-author";
const SECOND_AUTHOR = "second-author";
/** The most documents one release holds. */
const MEMBERS = 200;
const PAST = new Date("2020-01-01T00:00:00Z");

/** Each id's author is active, unless `away` names them. */
function runAs(away: ReadonlySet<string> = new Set()) {
  return {
    findUser: async (id: string) => {
      if (away.has(id)) throw new Error("the users table did not answer");
      return { id, isActive: true };
    },
    listRoleSlugs: async () => [],
  };
}

/** A release of `count` drafts, each by AUTHOR unless `authorOf` says. */
async function dueRelease(
  t: TestNextly,
  count: number,
  options: {
    scheduledBy?: string;
    authorOf?: (n: number) => string | null;
  } = {}
): Promise<{ releaseId: string; entries: string[] }> {
  const entries: string[] = [];
  for (let n = 0; n < count; n += 1) {
    entries.push(
      await writeAs(
        t,
        { id: AUTHOR, email: `${AUTHOR}@example.test` },
        `Spring ${n}`
      )
    );
  }
  const releaseId = await scheduledRelease(
    t,
    "Spring launch",
    entries,
    options
  );
  return { releaseId, entries };
}

/** A release of `entries`, due now, each published by its author. */
async function scheduledRelease(
  t: TestNextly,
  title: string,
  entries: readonly string[],
  options: {
    scheduledBy?: string;
    authorOf?: (n: number) => string | null;
  } = {}
): Promise<string> {
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({ title, createdBy: CREATOR });
  for (const [n, id] of entries.entries()) {
    await repo.addMember(
      {
        releaseId: release.id,
        scopeKind: "collection",
        scopeSlug: POSTS,
        entryId: id,
        locale: null,
        action: "publish",
        createdBy: options.authorOf ? options.authorOf(n) : AUTHOR,
      },
      ANY_EDITABLE_STATE
    );
  }
  const [row] = await repo.findReleases({ ids: [release.id] });
  await repo.scheduleRelease(
    release.id,
    PAST,
    "UTC",
    RELEASE_SCHEDULABLE_FROM,
    row.revision,
    options.scheduledBy === undefined
      ? undefined
      : { kind: "person", userId: options.scheduledBy }
  );
  return release.id;
}

/** A second author who may publish posts, as AUTHOR may. */
async function secondAuthorMayPublish(t: TestNextly): Promise<void> {
  await userWhoMay(t, SECOND_AUTHOR, "read", [POSTS]);
  await grantTo(t, SECOND_AUTHOR, "update", [POSTS]);
  await grantTo(t, SECOND_AUTHOR, "publish", [POSTS]);
}

/** One pass of the release drain over `t`, recording each release's run. */
function pass(
  t: TestNextly,
  away?: ReadonlySet<string>,
  repository: ReleasesRepository = new ReleasesRepository(t.adapter)
) {
  return applyDueReleases({
    repository,
    mutations: createReleaseMutations({
      contentApi: t.nextly,
      lockServer: lockServerOf(t),
    }),
    runAs: runAs(away),
    runTarget: systemRunTargetFor(t.adapter),
  });
}

async function authorMayPublish(t: TestNextly): Promise<void> {
  await userWhoMay(t, AUTHOR, "read", [POSTS]);
  await grantTo(t, AUTHOR, "update", [POSTS]);
  await grantTo(t, AUTHOR, "publish", [POSTS]);
}

/**
 * How many activity rows the documents themselves have. Counted rather than
 * picked by position: an unordered read returns rows in the order the
 * database keeps them, which MySQL takes from the random id.
 */
async function documentRowCount(t: TestNextly): Promise<number> {
  return (await rows(t)).filter(row => row.collection === POSTS).length;
}

async function publishEvents(
  t: TestNextly,
  entries: readonly string[]
): Promise<number> {
  const events = await t.adapter.select<{ subjectId: string; kind: string }>(
    CONTENT_EVENTS_TABLE,
    {
      where: {
        and: [
          { column: "kind", op: "=", value: "published" },
          { column: "subjectSlug", op: "=", value: POSTS },
        ],
      },
    }
  );
  return events.filter(event => entries.includes(event.subjectId)).length;
}

describe.each(getConfiguredTestDialects())("release runs (%s)", dialect => {
  it("records a due release publishing its documents as one row, the release for who scheduled it, through the drain", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId, entries } = await dueRelease(t, MEMBERS, {
      scheduledBy: SCHEDULER,
    });
    const before = await documentRowCount(t);

    let outcome: { published: number } | undefined;
    const drain = createReleasesDrainJob({
      db: t.adapter,
      contentApi: t.nextly,
      runAs: runAs(),
      onOutcome: result => {
        outcome = result;
      },
    });
    const now = new Date();
    await drain.handler(null, {
      jobId: "drain",
      attempt: 1,
      user: null,
      now,
      content: createJobContentApi(null, t.nextly),
      deadline: new Date(now.getTime() + 600_000),
    });
    expect(outcome).toMatchObject({ published: 1 });

    const all = await rows(t);
    // Each document has its History, as before; none has a row of its own.
    expect(await publishEvents(t, entries)).toBe(MEMBERS);
    expect(await documentRowCount(t)).toBe(before);
    const runs = runRows(all);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      collection: "content-releases",
      actorType: "release",
      userId: SCHEDULER,
      entryId: releaseId,
      entryTitle: "Spring launch",
    });
    expect(factsOf(runs[0])).toMatchObject({
      run: "scheduled-run",
      outcome: "finished",
      counts: { published: MEMBERS },
      collections: { posts: { published: MEMBERS } },
    });
  }, 300_000);

  it("records a release scheduled by the site for its creator", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2);

    await pass(t);

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      entryId: releaseId,
      actorType: "release",
      userId: CREATOR,
    });
  });

  it("records a release applied over two passes once, when it settles, counting both", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    await userWhoMay(t, "second-author", "read", [POSTS]);
    await grantTo(t, "second-author", "update", [POSTS]);
    await grantTo(t, "second-author", "publish", [POSTS]);
    const { releaseId } = await dueRelease(t, 4, {
      authorOf: n => (n < 3 ? AUTHOR : "second-author"),
    });
    const before = await documentRowCount(t);

    // The second author cannot be looked up this pass: their document waits,
    // and the release stays scheduled.
    const first = await pass(t, new Set(["second-author"]));
    expect(first).toMatchObject({ applied: 3, failed: 1, published: 0 });
    expect(runRows(await rows(t))).toEqual([]);

    const second = await pass(t);
    expect(second).toMatchObject({ published: 1 });

    const all = await rows(t);
    expect(await documentRowCount(t)).toBe(before);
    const runs = runRows(all);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ entryId: releaseId });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "finished",
      counts: { published: 4 },
    });
    expect(
      await t.getService("metaService").entriesWithPrefix("activity.run.")
    ).toEqual([]);
  }, 120_000);

  it("records a release stopped because it can never run as one row, failed, with why", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    // A document with no recorded author: nobody to publish it as, ever.
    const { releaseId } = await dueRelease(t, 1, { authorOf: () => null });

    const result = await pass(t);
    expect(result).toMatchObject({ blocked: 1 });

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      collection: "content-releases",
      entryId: releaseId,
    });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "failed",
      failedReason: "document-problem",
    });
  });

  it("publishes a release whose row cannot be written, and the next pass applies it no more", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2);
    await breakActivityInserts(t);
    const errors = captureErrors();

    expect(await pass(t)).toMatchObject({ published: 1, applied: 2 });

    const [release] = await new ReleasesRepository(t.adapter).findReleases({
      ids: [releaseId],
    });
    expect(release?.state).toBe("published");
    expect(await pass(t)).toMatchObject({ due: 0, applied: 0 });
    expect(lostRows(errors)).toEqual([
      expect.objectContaining({
        id: releaseId,
        outcome: "finished",
        run: "scheduled-run",
      }),
    ]);
    expectCodeOnly(errors, dialect);
    expect(await carries(t)).toEqual([]);
  });

  it("stops a release that can never run whose row cannot be written", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 1, { authorOf: () => null });
    await breakActivityInserts(t);
    const errors = captureErrors();

    expect(await pass(t)).toMatchObject({ blocked: 1 });

    const [release] = await new ReleasesRepository(t.adapter).findReleases({
      ids: [releaseId],
    });
    expect(release?.state).toBe("blocked");
    expect(await pass(t)).toMatchObject({ due: 0 });
    expect(lostRows(errors)).toEqual([
      expect.objectContaining({ id: releaseId, outcome: "failed" }),
    ]);
  });

  it("keeps a release held past its kept counts' lease unrecorded, then records it once when it publishes", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    await secondAuthorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2, {
      authorOf: n => (n === 0 ? AUTHOR : SECOND_AUTHOR),
    });

    // The second author's document waits; the first went live.
    await pass(t, new Set([SECOND_AUTHOR]));
    expect(runRows(await rows(t))).toEqual([]);

    // A start more than a week on finds the release still scheduled: its
    // kept counts wait on, with no row.
    expect(await recordStoppedRuns(targetOf(t), { now: daysOn(8) })).toBe(0);
    expect(runRows(await rows(t))).toEqual([]);
    expect(await carries(t)).toHaveLength(1);

    expect(await pass(t)).toMatchObject({ published: 1 });

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ entryId: releaseId });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "finished",
      counts: { published: 2 },
    });
    expect(await carries(t)).toEqual([]);
  });

  it("keeps a release's counts when the settle that ended its run rolls back, and records them when it settles", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const first = await dueRelease(t, 2);
    // A second release sharing a document: the two settle as one component.
    const secondId = await scheduledRelease(t, "Summer launch", [
      first.entries[1],
    ]);

    // The second release moves after the plan, so the component's settle
    // misses its fence, after the first release's run was ended in it.
    let moved = false;
    class MovedMidSettle extends ReleasesRepository {
      override async markReleasesPublished(
        ...args: Parameters<ReleasesRepository["markReleasesPublished"]>
      ): Promise<readonly string[]> {
        if (!moved) {
          moved = true;
          await bumpRevision(t, secondId);
        }
        return super.markReleasesPublished(...args);
      }
    }
    const firstPass = await pass(t, undefined, new MovedMidSettle(t.adapter));
    expect(firstPass).toMatchObject({ published: 0 });
    const appliedForFirst = firstPass.outcomes.filter(
      o => o.releaseId === first.releaseId && o.failure === null
    ).length;
    expect(appliedForFirst).toBeGreaterThan(0);
    expect(runRows(await rows(t))).toEqual([]);

    expect(await pass(t)).toMatchObject({ published: 2 });

    const firstRow = runRows(await rows(t)).find(
      row => row.entryId === first.releaseId
    );
    expect(factsOf(firstRow ?? ({} as ActivityRow))).toMatchObject({
      outcome: "finished",
      counts: { published: appliedForFirst },
    });
  });

  it("records a release cancelled after part of it went live as one row, cancelled, with what it changed", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2, {
      authorOf: n => (n === 0 ? AUTHOR : SECOND_AUTHOR),
    });
    await pass(t, new Set([SECOND_AUTHOR]));

    expect(
      await new ReleasesRepository(t.adapter).cancelRelease(releaseId, {
        kind: "person",
        userId: SCHEDULER,
      })
    ).toBe(true);

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      collection: "content-releases",
      entryId: releaseId,
      userId: CREATOR,
    });
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "cancelled",
      counts: { published: 1 },
    });
    expect(await carries(t)).toEqual([]);
  });

  it("records a release stopped from its own screen after part of it went live as one row, with why", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2, {
      authorOf: n => (n === 0 ? AUTHOR : SECOND_AUTHOR),
    });
    await pass(t, new Set([SECOND_AUTHOR]));

    expect(
      await new ReleasesRepository(t.adapter).blockReleases([
        { id: releaseId, scheduledAt: PAST, reason: "not-approved" },
      ])
    ).toEqual([releaseId]);

    const runs = runRows(await rows(t));
    expect(runs).toHaveLength(1);
    expect(factsOf(runs[0])).toMatchObject({
      outcome: "failed",
      failedReason: "not-approved",
      counts: { published: 1 },
    });
    expect(await carries(t)).toEqual([]);
  });

  it("cancels a release part of which went live whose row cannot be written, and clears what its pass kept", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 2, {
      authorOf: n => (n === 0 ? AUTHOR : SECOND_AUTHOR),
    });
    await pass(t, new Set([SECOND_AUTHOR]));
    expect(await carries(t)).toHaveLength(1);
    await breakActivityInserts(t);
    const errors = captureErrors();

    expect(
      await new ReleasesRepository(t.adapter).cancelRelease(releaseId)
    ).toBe(true);

    const [release] = await new ReleasesRepository(t.adapter).findReleases({
      ids: [releaseId],
    });
    expect(release?.state).toBe("cancelled");
    expect(lostRows(errors)).toEqual([
      expect.objectContaining({
        id: releaseId,
        outcome: "cancelled",
        run: "scheduled-run",
      }),
    ]);
    expectCodeOnly(errors, dialect);
    expect(await carries(t)).toEqual([]);
  });

  it("records no run row for a release cancelled before any pass changed anything", async () => {
    const t = await boot(dialect);
    await authorMayPublish(t);
    const { releaseId } = await dueRelease(t, 1);

    expect(
      await new ReleasesRepository(t.adapter).cancelRelease(releaseId)
    ).toBe(true);

    expect(runRows(await rows(t))).toEqual([]);
  });
});
