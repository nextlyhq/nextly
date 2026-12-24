/**
 * A plugin schedule whose job keeps failing is one job, on every dialect.
 *
 * The job a schedule runs keeps trying once its attempts run out, as a sweep
 * does: it becomes Stuck, stays queued and is tried on its slow schedule. So
 * while it is still failing, each new window is recorded with no job of its
 * own, and the schedule's failure is one Stuck job, reported once, rather
 * than one more failing job, and one more alert, per window. That holds past
 * the windows' retention: the window naming the failing job is old by then,
 * and is pruned. Once the job works again, the next window queues a job.
 *
 * Reports are counted as the failed job alert's items in the notices table:
 * the real runner raising the real alert, read where a person would see it.
 *
 * @module domains/schedules/__tests__/schedule-stuck-job.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { container } from "../../../di/container";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import {
  JOB_FAILED_NOTICE,
  jobOfOccurrence,
} from "../../jobs/job-failed-notice";
import { defineJob, type JobRegistry } from "../../jobs/job-registry";
import type { JobRow } from "../../jobs/jobs-repository";
import { JOBS_TABLE } from "../../jobs/jobs-table";
import { runJobsPass } from "../../jobs/jobs-runner";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const PLUGIN = "@test/stuck-schedule";
const JOB = "test-stuck-schedule:tick";
const DAY = 24 * 60 * 60 * 1000;

/**
 * Boot with a plugin whose hourly schedule runs `JOB`, which throws while
 * `failure.error` is set, and one super admin for the alert to reach.
 */
async function boot(
  dialect: TestDialect,
  failure: { error: string | null }
): Promise<TestNextly> {
  const plugin = definePlugin({
    name: PLUGIN,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      jobs: [
        defineJob({
          slug: JOB,
          handler: async () => {
            if (failure.error !== null) throw new Error(failure.error);
          },
        }),
      ],
      schedules: [{ slug: "tick", cron: "0 * * * *", job: JOB, input: {} }],
    },
  });
  current = await createTestNextly(
    dialect === "sqlite"
      ? { plugins: [plugin] }
      : { dialect, plugins: [plugin] }
  );
  // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing
  // about those databases.
  expect(current.adapter.dialect).toBe(dialect);
  await seedLiveAuthor(current);
  return current;
}

/**
 * One jobs pass at `at`, as the jobs route runs it. Jitter pinned low, so a
 * Stuck job's next try (54 minutes on) is due by the next hourly pass.
 */
function pass(t: TestNextly, at: Date) {
  return runJobsPass(t.adapter, container.get<JobRegistry>("jobRegistry"), {
    now: () => at,
    random: () => 0,
    maxDurationMs: 10_000,
    retentionMs: null,
  });
}

/** Hourly passes, five minutes past each hour, from `from`'s hour. */
async function hourlyPasses(
  t: TestNextly,
  from: Date,
  hours: number
): Promise<void> {
  for (let hour = 0; hour < hours; hour += 1) {
    await pass(t, new Date(from.getTime() + hour * 60 * 60 * 1000));
  }
}

/** Every job the schedule queued, oldest first. */
function jobsOf(t: TestNextly): Promise<JobRow[]> {
  return t.adapter.select<JobRow>(JOBS_TABLE, {
    where: { and: [{ column: "slug", op: "=", value: JOB }] },
    orderBy: [{ column: "createdAt", direction: "asc" }],
  });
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

describe.each(getConfiguredTestDialects())(
  "a plugin schedule whose job keeps failing (%s)",
  dialect => {
    it("is one Stuck job, reported once, also once its windows are pruned, and queues again once it works", async () => {
      const failure: { error: string | null } = { error: "Not found." };
      const t = await boot(dialect, failure);
      const start = new Date("2026-03-01T00:05:00.000Z");

      // 00:00 is first sight (no job); 01:00 queues the job; it fails at
      // every hourly pass after, its fifth failure (05:00) leaving it Stuck,
      // and is tried at 06:00 and 07:00 on its slow schedule.
      await hourlyPasses(t, start, 8);
      const [only, ...more] = await jobsOf(t);
      expect(more).toHaveLength(0);
      expect(only).toMatchObject({ state: "pending", attemptCount: 7 });
      expect(only?.stuckSince).not.toBeNull();
      expect(await reports(t, only?.id ?? "")).toHaveLength(1);

      // Forty days on: the windows that named the job are past the 30-day
      // retention, and this pass prunes them, keeping only its latest.
      const later = new Date(start.getTime() + 40 * DAY + 7 * 60 * 60 * 1000);
      await hourlyPasses(t, later, 2);
      const afterPrune = await jobsOf(t);
      expect(afterPrune.map(job => job.id)).toEqual([only?.id]);
      expect(afterPrune[0]).toMatchObject({
        state: "pending",
        attemptCount: 9,
      });
      expect(await reports(t, only?.id ?? "")).toHaveLength(1);

      // It works again: the Stuck job ends done and its alert closes. That
      // pass's window came while it was still failing, so the next window
      // is the one that queues a fresh job.
      failure.error = null;
      await hourlyPasses(t, new Date(later.getTime() + 2 * 60 * 60 * 1000), 2);
      const healed = await jobsOf(t);
      expect(healed.map(job => job.state)).toEqual(["done", "done"]);
      expect(healed[0]?.id).toBe(only?.id);
      expect(
        (await reports(t, only?.id ?? "")).filter(report => report.open)
      ).toHaveLength(0);
    });
  }
);
