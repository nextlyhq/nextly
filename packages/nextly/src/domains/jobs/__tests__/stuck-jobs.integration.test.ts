/**
 * A recurring job that keeps failing, against a REAL database.
 *
 * What only a database can say: that the Stuck row keeps its dedupe key, so
 * the unique index stops every later pass from queueing a fresh copy; that its
 * marks persist between instances, so a second instance neither reports the
 * same error again nor starts the count over; that two instances racing on it
 * report it once; that a kick (`runSweepNow`) leaves it alone; that a row
 * written by an older instance, which names none of the new columns, still
 * runs; and that a Stuck row is due, under the unchanged due rule an older
 * instance reads, only at its hour mark.
 *
 * Reports are counted as the failed job alert's items in the notices table:
 * the real runner raising the real alert, read where a person would see it.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { JOB_FAILED_NOTICE, jobOfOccurrence } from "../job-failed-notice";
import {
  cancelJob,
  installedJobPersonActionDeps,
  retryJob,
} from "../job-person-actions";
import { JobRegistry, defineJob } from "../job-registry";
import { JobsRepository, type JobRow } from "../jobs-repository";
import { JOBS_TABLE } from "../jobs-table";
import { runJobsPass, runSweepNow, sweepDedupeKey } from "../jobs-runner";
import { UnrecoverableJobError } from "../unrecoverable-job-error";

const START = new Date("2026-03-01T00:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const SLUG = "test:stuck-sweep";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A site with one super admin, so a failed job alert has someone to reach. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  await seedLiveAuthor(current);
  return current;
}

/**
 * One instance's job types: a sweep that throws `failure.error` while it is
 * set. Each call is a separate registry, as each instance builds its own.
 */
function instance(failure: { error: string | null }): JobRegistry {
  const registry = new JobRegistry();
  registry.register(
    defineJob({
      slug: SLUG,
      sweep: true,
      handler: async (_input: null) => {
        if (failure.error !== null) throw new Error(failure.error);
      },
    })
  );
  return registry;
}

/** One pass at `at`, as a trigger runs it, its jitter pinned mid-way. */
function passAt(
  t: TestNextly,
  registry: JobRegistry,
  at: Date,
  runnerId?: string
) {
  return runJobsPass(t.adapter, registry, {
    now: () => at,
    random: () => 0.5,
    retentionMs: null,
    ...(runnerId === undefined ? {} : { runnerId }),
  });
}

/** Passes every `stepMs` from `from`, `count` of them. */
async function passes(
  t: TestNextly,
  registry: JobRegistry,
  from: Date,
  count: number,
  stepMs: number
): Promise<void> {
  for (let n = 0; n < count; n += 1) {
    await passAt(t, registry, new Date(from.getTime() + n * stepMs));
  }
}

/** Every row of the sweep, oldest first. */
async function sweepRows(t: TestNextly): Promise<JobRow[]> {
  return t.adapter.select<JobRow>(JOBS_TABLE, {
    where: { and: [{ column: "slug", op: "=", value: SLUG }] },
    orderBy: [{ column: "createdAt", direction: "asc" }],
  });
}

/** The sweep's one row, asserting there is exactly one. */
async function onlyRow(t: TestNextly): Promise<JobRow> {
  const rows = await sweepRows(t);
  expect(rows).toHaveLength(1);
  return rows[0] as JobRow;
}

/** The failed job alert's items for a job: each one a report. */
async function reports(
  t: TestNextly,
  jobId: string
): Promise<{ occurrence: string; open: boolean }[]> {
  const rows = await t.adapter.select<{
    occurrence: unknown;
    resolvedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["occurrence", "resolvedAt"],
    where: { and: [{ column: "kind", op: "=", value: JOB_FAILED_NOTICE.key }] },
  });
  const byOccurrence = new Map<string, boolean>();
  for (const row of rows) {
    const occurrence = String(row.occurrence);
    if (jobOfOccurrence(occurrence) !== jobId) continue;
    const open = row.resolvedAt === null || row.resolvedAt === undefined;
    byOccurrence.set(
      occurrence,
      (byOccurrence.get(occurrence) ?? false) || open
    );
  }
  return [...byOccurrence].map(([occurrence, open]) => ({ occurrence, open }));
}

/** Run passes five minutes apart until the sweep is Stuck (the fifth). */
async function makeStuck(
  t: TestNextly,
  failure: { error: string | null }
): Promise<JobRow> {
  await passes(t, instance(failure), START, 5, 5 * MINUTE);
  const stuck = await onlyRow(t);
  expect(stuck.stuckSince).not.toBeNull();
  return stuck;
}

/** One job's row by its id. */
async function rowOf(t: TestNextly, id: string): Promise<JobRow> {
  const [found] = await t.adapter.select<JobRow>(JOBS_TABLE, {
    where: { and: [{ column: "id", op: "=", value: id }] },
  });
  expect(found).toBeDefined();
  return found as JobRow;
}

/**
 * A one-off job of `slug`, which no instance knows, made Stuck: deferred
 * once, then found unknown again ten minutes on. Its id.
 */
async function stuckUnknownJob(t: TestNextly, slug: string): Promise<string> {
  const { id } = await new JobsRepository(t.adapter).enqueue({
    slug,
    input: null,
    runAt: null,
    runAsUserId: null,
    dedupeKey: null,
    now: START,
  });
  const empty = new JobRegistry();
  await passAt(t, empty, START);
  await passAt(t, empty, new Date(START.getTime() + 10 * MINUTE));
  expect((await rowOf(t, id)).stuckSince).not.toBeNull();
  return id;
}

describe.each(getConfiguredTestDialects())(
  "a recurring job that keeps failing (%s)",
  dialect => {
    it("becomes one Stuck row that keeps its key, so later passes queue nothing, reported once", async () => {
      const t = await boot(dialect);
      const failure = { error: "Not found." };

      // Twelve passes over an hour.
      await passes(t, instance(failure), START, 12, 5 * MINUTE);

      const stuck = await onlyRow(t);
      expect(stuck).toMatchObject({
        state: "pending",
        attemptCount: 5,
        dedupeKey: sweepDedupeKey(SLUG),
        lastError: "Not found.",
      });
      expect(stuck.stuckSince).not.toBeNull();
      expect(stuck.alertedAt).not.toBeNull();
      expect(stuck.nextAttemptAt?.getTime()).toBe(
        START.getTime() + 80 * MINUTE
      );
      expect(await reports(t, stuck.id)).toHaveLength(1);
    });

    it("keeps its state across instances: another instance tries it hourly and does not report it again", async () => {
      const t = await boot(dialect);
      const failure = { error: "Not found." };
      const stuck = await makeStuck(t, failure);

      // A second instance, its own registry and runner, after the hour.
      await passAt(
        t,
        instance(failure),
        new Date(START.getTime() + 81 * MINUTE),
        "instance-b"
      );
      const after = await onlyRow(t);
      expect(after.id).toBe(stuck.id);
      expect(after.attemptCount).toBe(6);
      expect(after.stuckSince?.getTime()).toBe(stuck.stuckSince?.getTime());
      expect(await reports(t, stuck.id)).toHaveLength(1);

      // A changed error a day later is reported once, and replaces the
      // first report.
      failure.error = "connect ECONNREFUSED 10.0.0.4:5432";
      await passAt(
        t,
        instance(failure),
        new Date(START.getTime() + 26 * HOUR),
        "instance-c"
      );
      const listed = await reports(t, stuck.id);
      expect(listed).toHaveLength(2);
      expect(listed.filter(report => report.open)).toHaveLength(1);
    });

    it("is reported once when two instances run it at the same moment", async () => {
      const t = await boot(dialect);
      const failure = { error: "Not found." };
      const registry = instance(failure);
      // Four attempts spent: the next one makes it Stuck.
      await passes(t, registry, START, 4, 5 * MINUTE);
      const before = await onlyRow(t);
      expect(before.attemptCount).toBe(4);

      const at = new Date(START.getTime() + 20 * MINUTE);
      await Promise.all([
        passAt(t, instance(failure), at, "instance-a"),
        passAt(t, instance(failure), at, "instance-b"),
      ]);

      const stuck = await onlyRow(t);
      expect(stuck.attemptCount).toBe(5);
      expect(stuck.stuckSince).not.toBeNull();
      expect(await reports(t, stuck.id)).toHaveLength(1);
    });

    it("is left alone by a kick: no fresh row, no run, its marks unchanged", async () => {
      const t = await boot(dialect);
      const failure = { error: "Not found." };
      const stuck = await makeStuck(t, failure);

      const result = await runSweepNow(t.adapter, instance(failure), SLUG, {
        now: () => new Date(START.getTime() + 30 * MINUTE),
        random: () => 0.5,
      });

      expect(result.claimed).toBe(0);
      const after = await onlyRow(t);
      expect(after).toMatchObject({
        id: stuck.id,
        attemptCount: stuck.attemptCount,
        alertedFingerprint: stuck.alertedFingerprint,
      });
      expect(after.stuckSince?.getTime()).toBe(stuck.stuckSince?.getTime());
      expect(after.alertedAt?.getTime()).toBe(stuck.alertedAt?.getTime());
      expect(after.nextAttemptAt?.getTime()).toBe(
        stuck.nextAttemptAt?.getTime()
      );
      expect(await reports(t, stuck.id)).toHaveLength(1);
    });

    it("runs on the next pass after Retry now, and a failure then is reported again", async () => {
      const t = await boot(dialect);
      const failure = { error: "Not found." };
      const stuck = await makeStuck(t, failure);

      // The person acts at the test's clock, half an hour on: before the
      // hourly try, so Retry now is what makes it due.
      const deps = {
        ...installedJobPersonActionDeps(),
        now: () => new Date(START.getTime() + 25 * MINUTE),
      };
      const answer = await retryJob(deps, {
        id: stuck.id,
        caller: null,
        actor: undefined,
      });
      expect(answer.job.nextAttemptAt).toBeNull();
      expect(answer.job.alertedFingerprint).toBeNull();

      await passAt(
        t,
        instance(failure),
        new Date(START.getTime() + 30 * MINUTE)
      );
      const after = await onlyRow(t);
      expect(after.attemptCount).toBe(6);
      const listed = await reports(t, stuck.id);
      expect(listed).toHaveLength(2);
      expect(listed.filter(report => report.open)).toHaveLength(1);
    });

    it("reports a failure after Retry now even when its hourly try was already due", async () => {
      const t = await boot(dialect);
      const failure = { error: "Not found." };
      const stuck = await makeStuck(t, failure);
      // Its hourly try came due at +80 minutes and no pass has run since, as
      // on a scheduler that calls the jobs route rarely.
      expect(stuck.nextAttemptAt?.getTime()).toBe(
        START.getTime() + 80 * MINUTE
      );

      const deps = {
        ...installedJobPersonActionDeps(),
        now: () => new Date(START.getTime() + 85 * MINUTE),
      };
      const answer = await retryJob(deps, {
        id: stuck.id,
        caller: null,
        actor: undefined,
      });
      expect(answer.job.alertedFingerprint).toBeNull();

      // The same error: reported because the person asked for this try.
      await passAt(
        t,
        instance(failure),
        new Date(START.getTime() + 86 * MINUTE)
      );
      expect((await onlyRow(t)).attemptCount).toBe(6);
      const listed = await reports(t, stuck.id);
      expect(listed).toHaveLength(2);
      expect(listed.filter(report => report.open)).toHaveLength(1);
    });

    it("refuses Retry now while a runner is trying it, and lands once it is free", async () => {
      const t = await boot(dialect);
      const failure = { error: "Not found." };
      const stuck = await makeStuck(t, failure);
      const repository = new JobsRepository(t.adapter);
      const due = new Date(START.getTime() + 90 * MINUTE);
      const claimed = await repository.claim(stuck.id, "runner-1", due, 30_000);
      expect(claimed).not.toBeNull();

      // The repository's write is fenced on the lease, as Retry now asks it.
      expect(
        await repository.makeStuckDueNow({
          id: stuck.id,
          personActions: "[]",
          readPersonActions: null,
          now: due,
        })
      ).toBe(false);
      const lapsed = new Date(due.getTime() + 60_000);
      expect(
        await repository.makeStuckDueNow({
          id: stuck.id,
          personActions: "[]",
          readPersonActions: null,
          now: lapsed,
        })
      ).toBe(true);
      expect((await onlyRow(t)).nextAttemptAt).toBeNull();
    });

    it("lets no runner whose lease lapsed put the hourly try back after Retry now", async () => {
      const t = await boot(dialect);
      const stuck = await makeStuck(t, { error: "Not found." });
      const repository = new JobsRepository(t.adapter);
      const due = new Date(START.getTime() + 90 * MINUTE);
      expect(
        await repository.claim(stuck.id, "runner-1", due, 30_000)
      ).not.toBeNull();
      // Its handler stalls past the lease, and a person asks for Retry now.
      const lapsed = new Date(due.getTime() + 60_000);
      expect(
        await repository.makeStuckDueNow({
          id: stuck.id,
          personActions: "[]",
          readPersonActions: null,
          now: lapsed,
        })
      ).toBe(true);

      // The stalled attempt finishes late, still Stuck: its write no longer
      // lands, so the try the person asked for stays due now.
      const late = await repository.finalizeOutcome({
        id: stuck.id,
        runnerId: "runner-1",
        outcome: "stuck",
        nextAttemptAt: new Date(lapsed.getTime() + HOUR),
        lastError: "Not found.",
        now: new Date(lapsed.getTime() + 1_000),
        stuckSince: stuck.stuckSince ?? START,
      });
      expect(late).toBeNull();
      expect((await onlyRow(t)).nextAttemptAt).toBeNull();
    });

    it("forgets a report the alert could not record only while it is the one on record", async () => {
      const t = await boot(dialect);
      const stuck = await makeStuck(t, { error: "Not found." });
      expect(stuck.alertedFingerprint).not.toBeNull();
      const repository = new JobsRepository(t.adapter);

      // Another fingerprint: a newer decision is on record, and stays.
      await repository.forgetReport({
        id: stuck.id,
        fingerprint: "ffffffffffffffff",
      });
      expect((await onlyRow(t)).alertedFingerprint).toBe(
        stuck.alertedFingerprint
      );

      await repository.forgetReport({
        id: stuck.id,
        fingerprint: stuck.alertedFingerprint ?? "",
      });
      expect((await onlyRow(t)).alertedFingerprint).toBeNull();
    });

    it("leaves a discarded Stuck job out of the Stuck jobs a list read adds", async () => {
      const t = await boot(dialect);
      const id = await stuckUnknownJob(t, "test:gone");
      const repository = new JobsRepository(t.adapter);
      const attention = () =>
        repository
          .listRecent({ limit: 10, states: ["failed"], stuck: "also" })
          .then(rows => rows.map(row => row.id));
      // The control: while Stuck, the read that finds everything needing
      // attention finds it.
      expect(await attention()).toContain(id);

      await cancelJob(
        {
          ...installedJobPersonActionDeps(),
          now: () => new Date(START.getTime() + 11 * MINUTE),
        },
        { id, caller: null, actor: undefined }
      );
      expect((await rowOf(t, id)).state).toBe("cancelled");
      expect(await attention()).not.toContain(id);
    });

    it("starts a job whose type came back and then failed for good afresh when retried, not Stuck", async () => {
      const t = await boot(dialect);
      const id = await stuckUnknownJob(t, "test:back");
      // Its job type is deployed again, and its handler finds the work gone.
      const back = new JobRegistry();
      back.register(
        defineJob({
          slug: "test:back",
          handler: async (_input: null) => {
            throw new UnrecoverableJobError("SOURCE_DELETED");
          },
        })
      );
      await passAt(t, back, new Date(START.getTime() + 20 * MINUTE));
      expect((await rowOf(t, id)).state).toBe("failed");

      await retryJob(
        {
          ...installedJobPersonActionDeps(),
          now: () => new Date(START.getTime() + 21 * MINUTE),
        },
        { id, caller: null, actor: undefined }
      );
      expect(await rowOf(t, id)).toMatchObject({
        state: "pending",
        attemptCount: 0,
        stuckSince: null,
        alertedFingerprint: null,
        alertedAt: null,
      });
    });

    it("is cleared by a success, which closes its alert, and the next pass queues a fresh sweep", async () => {
      const t = await boot(dialect);
      const failure: { error: string | null } = { error: "Not found." };
      const stuck = await makeStuck(t, failure);

      failure.error = null;
      await passAt(t, instance(failure), new Date(START.getTime() + 2 * HOUR));

      const rows = await sweepRows(t);
      const done = rows.find(row => row.id === stuck.id);
      expect(done).toMatchObject({
        state: "done",
        stuckSince: null,
        alertedFingerprint: null,
        dedupeKey: null,
      });
      expect(
        (await reports(t, stuck.id)).filter(report => report.open)
      ).toHaveLength(0);

      await passAt(
        t,
        instance(failure),
        new Date(START.getTime() + 2 * HOUR + MINUTE)
      );
      expect(await sweepRows(t)).toHaveLength(2);
    });

    it("runs a row an older instance wrote, which names none of the new columns", async () => {
      const t = await boot(dialect);
      const ran: string[] = [];
      const registry = new JobRegistry();
      registry.register(
        defineJob({
          slug: "test:older",
          handler: async (_input, context) => {
            ran.push(context.jobId);
          },
        })
      );
      // The insert an older instance makes: its own column list, no more.
      await t.adapter.insert(JOBS_TABLE, {
        id: "older-row",
        slug: "test:older",
        input: null,
        state: "pending",
        run_at: null,
        run_as_user_id: null,
        dedupe_key: null,
        attempt_count: 0,
        next_attempt_at: null,
        locked_by: null,
        locked_until: null,
        last_error: null,
        cancel_requested_at: null,
        person_actions: null,
        released_dedupe_key: null,
        created_at: START,
        updated_at: START,
      });

      await passAt(t, registry, START);

      expect(ran).toEqual(["older-row"]);
      const [row] = await t.adapter.select<JobRow>(JOBS_TABLE, {
        where: { and: [{ column: "id", op: "=", value: "older-row" }] },
      });
      expect(row).toMatchObject({ state: "done", stuckSince: null });
    });

    it("is due, under the due rule an older instance reads, only at its hour mark", async () => {
      const t = await boot(dialect);
      const stuck = await makeStuck(t, { error: "Not found." });
      const repository = new JobsRepository(t.adapter);
      const dueAt = (at: Date) =>
        repository
          .findDue({ now: at, limit: 10 })
          .then(rows => rows.map(row => row.id));

      expect(await dueAt(new Date(START.getTime() + 50 * MINUTE))).toEqual([]);
      expect(await dueAt(new Date(START.getTime() + 80 * MINUTE))).toEqual([
        stuck.id,
      ]);
    });

    it("tries a job whose type no instance knows every ten minutes, and reports it once", async () => {
      const t = await boot(dialect);
      const { id } = await new JobsRepository(t.adapter).enqueue({
        slug: "test:gone",
        input: null,
        runAt: null,
        runAsUserId: null,
        dedupeKey: null,
        now: START,
      });
      const empty = new JobRegistry();

      await passAt(t, empty, START);
      const [first] = await t.adapter.select<JobRow>(JOBS_TABLE, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      expect(first?.nextAttemptAt?.getTime()).toBe(
        START.getTime() + 10 * MINUTE
      );
      expect(await reports(t, id)).toHaveLength(0);

      for (let minute = 1; minute <= 40; minute += 1) {
        await passAt(t, empty, new Date(START.getTime() + minute * MINUTE));
      }
      const [after] = await t.adapter.select<JobRow>(JOBS_TABLE, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      expect(after).toMatchObject({ state: "pending", attemptCount: 0 });
      expect(after?.stuckSince?.getTime()).toBe(START.getTime() + 10 * MINUTE);
      expect(await reports(t, id)).toHaveLength(1);
    });
  }
);
