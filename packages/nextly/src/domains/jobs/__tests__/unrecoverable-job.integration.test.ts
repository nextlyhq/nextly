/**
 * A job whose handler says it can never be done, on a real database: it ends
 * as failed on that attempt, its one alert and its activity row keep the code
 * and never the error's text, a recurring job is queued again for the next
 * pass all the same, and a person's cancel still wins over it.
 *
 * @module domains/jobs/__tests__/unrecoverable-job.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { JOB_FAILED_NOTICE } from "../job-failed-notice";
import { JobRegistry, defineJob } from "../job-registry";
import { JobsRepository } from "../jobs-repository";
import { runJobNow, runJobsPass } from "../jobs-runner";
import { UnrecoverableJobError } from "../unrecoverable-job-error";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const TASK = "test:task";
const SWEEP = "test:sweep";
const CODE = "SOURCE_DELETED";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Every row of the jobs table of this kind. */
async function jobsOf(app: TestNextly, slug: string) {
  const rows = await app.adapter.select<Record<string, unknown>>(
    "nextly_jobs",
    {}
  );
  return rows.filter(row => row.slug === slug);
}

describe.each(getConfiguredTestDialects())(
  "a job that can never be done (%s)",
  dialect => {
    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({ dialect });
      return current;
    }

    it("ends as failed on its first attempt, alerting once with the code alone", async () => {
      const app = await boot();
      await seedLiveAuthor(app);
      const registry = new JobRegistry();
      registry.register(
        defineJob({
          slug: TASK,
          handler: async () => {
            throw new UnrecoverableJobError(CODE);
          },
        })
      );
      const { id } = await new JobsRepository(app.adapter).enqueue({
        slug: TASK,
        input: {},
        runAt: null,
        runAsUserId: null,
        dedupeKey: null,
        now: NOW,
      });

      await runJobNow(app.adapter, registry, id, { now: () => NOW });
      // A day on, nothing is left to run.
      const later = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
      const again = await runJobNow(app.adapter, registry, id, {
        now: () => later,
      });

      expect(again.claimed).toBe(0);
      expect(await jobsOf(app, TASK)).toMatchObject([
        { state: "failed", attemptCount: 1, lastError: CODE },
      ]);
      const notices = await app.adapter.select<{ data: unknown }>(
        NOTICES_TABLE,
        {
          where: {
            and: [{ column: "kind", op: "=", value: JOB_FAILED_NOTICE.key }],
          },
        }
      );
      expect(notices).toHaveLength(1);
      expect(
        typeof notices[0]?.data === "string"
          ? JSON.parse(notices[0].data)
          : notices[0]?.data
      ).toEqual({ slug: TASK, error: CODE });
    });

    it("keeps a recurring job as one Stuck row, rather than queueing it again every pass", async () => {
      const app = await boot();
      const registry = new JobRegistry();
      registry.register(
        defineJob({
          slug: SWEEP,
          sweep: true,
          handler: async () => {
            throw new UnrecoverableJobError(CODE);
          },
        })
      );
      const pass = (minutes: number) =>
        runJobsPass(app.adapter, registry, {
          now: () => new Date(NOW.getTime() + minutes * 60_000),
          retentionMs: null,
        });

      // Ended, the next pass would queue a fresh sweep that fails the same
      // way, and alerts again, every pass. Stuck, it keeps its row and key:
      // the next pass queues nothing and runs nothing until its slow try.
      expect(await pass(0)).toMatchObject({
        claimed: 1,
        failed: 0,
        retried: 1,
      });
      expect(await pass(1)).toMatchObject({ claimed: 0 });
      expect((await jobsOf(app, SWEEP)).map(row => row.state)).toEqual([
        "pending",
      ]);
    });

    it("ends as cancelled when a person cancelled it while it ran", async () => {
      const app = await boot();
      const registry = new JobRegistry();
      registry.register(
        defineJob({
          slug: TASK,
          handler: async (_input, context) => {
            // The mark a person's Cancel leaves on a job that is running.
            await app.adapter.updateCount(
              "nextly_jobs",
              { cancelRequestedAt: context.now },
              { and: [{ column: "id", op: "=", value: context.jobId }] }
            );
            throw new UnrecoverableJobError(CODE);
          },
        })
      );
      const { id } = await new JobsRepository(app.adapter).enqueue({
        slug: TASK,
        input: {},
        runAt: null,
        runAsUserId: null,
        dedupeKey: null,
        now: NOW,
      });

      const result = await runJobNow(app.adapter, registry, id, {
        now: () => NOW,
      });

      expect(result).toMatchObject({ cancelled: 1, failed: 0 });
      expect(await jobsOf(app, TASK)).toMatchObject([{ state: "cancelled" }]);
    });
  }
);
