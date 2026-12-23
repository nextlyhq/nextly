/**
 * Whether scheduled work is running, against a real database, on every
 * configured dialect.
 *
 * - Every jobs pass records when it started, whichever trigger pulled it: the
 *   drain secret and a signed-in person who may manage background jobs, both
 *   through the real route; a job run on demand (`runJobNow`) records nothing.
 * - The site's first start is recorded once and kept: a later start leaves it.
 * - The loader answers from the database alone, with no runner at all: late
 *   for a job due for more than 15 minutes, not running for an overdue
 *   release or single-document schedule with an empty jobs queue, and nothing
 *   once a pass has started and nothing due is left over.
 * - Under `next dev`'s mode flag it answers nothing.
 */

// Set before the harness boots (env validation reads them once): a session
// can be signed, and the drain secret authorizes the trigger.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";
const DRAIN_SECRET = "scheduled-work-drain-secret-at-least-32-chars";
process.env.NEXTLY_DRAIN_SECRET = DRAIN_SECRET;

import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, text } from "../../../config";
import { runPostInitTasks } from "../../../init/post-init-tasks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import { JobRegistry, defineJob } from "../../jobs/job-registry";
import { JobsRepository } from "../../jobs/jobs-repository";
import { runJobNow, runJobsPass } from "../../jobs/jobs-runner";
import { MetaService } from "../../meta/services/meta-service";
import { ReleasesRepository } from "../../releases/releases-repository";
import { scheduleAsItStands } from "../../releases/__tests__/helpers/release-writes";
import { readScheduledWorkState } from "../read-scheduled-work-state";
import {
  JOBS_LAST_PASS_STARTED_AT_KEY,
  SITE_FIRST_STARTED_AT_KEY,
  recordSiteFirstStarted,
} from "../scheduled-work-times";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  _resetEnvCache();
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
    ],
  });
  return current;
}

const meta = (t: TestNextly): MetaService =>
  new MetaService(t.adapter, consoleLogger);

/** A stored time, as the loader reads it back. */
async function storedTime(t: TestNextly, key: string): Promise<Date | null> {
  const value = await meta(t).get(key);
  return typeof value === "string" ? new Date(value) : null;
}

const minutes = (n: number): number => n * 60_000;
const TASK = "test:scheduled-work";

/** A registry with one job that does nothing, as a real one would succeed. */
function registry(): JobRegistry {
  const jobs = new JobRegistry();
  jobs.register(defineJob({ slug: TASK, handler: async () => {} }));
  return jobs;
}

/** A job of that kind, queued at `at`: due from then on, or from `runAt`. */
function queueJob(
  t: TestNextly,
  at: Date,
  runAt: Date | null = null
): Promise<{ id: string }> {
  return new JobsRepository(t.adapter).enqueue({
    slug: TASK,
    input: {},
    runAt,
    runAsUserId: null,
    dedupeKey: null,
    now: at,
  });
}

/** An empty release of `kind`, scheduled for `at`. */
async function scheduled(
  t: TestNextly,
  kind: "release" | "single",
  at: Date
): Promise<void> {
  const repo = new ReleasesRepository(t.adapter);
  const release = await repo.createRelease({ title: "Launch", kind });
  expect(await scheduleAsItStands(repo, release.id, at, "UTC")).toBe(true);
}

/** POST the jobs trigger through the real route handlers. */
async function pullTrigger(headers: Record<string, string>): Promise<number> {
  const response = await createDynamicHandlers().POST(
    new Request("http://localhost/api/jobs/run", {
      method: "POST",
      headers: { origin: "http://localhost", ...headers },
    }),
    { params: Promise.resolve({ params: ["jobs", "run"] }) }
  );
  return response.status;
}

describe.each(getConfiguredTestDialects())(
  "scheduled work (%s)",
  (dialect: TestDialect) => {
    describe("a pass records when it started", () => {
      it("records it, and moves it on, when a pass runs", async () => {
        const t = await boot(dialect);
        const first = new Date(Date.now() - minutes(30));
        await runJobsPass(t.adapter, registry(), { now: () => first });
        expect(await storedTime(t, JOBS_LAST_PASS_STARTED_AT_KEY)).toEqual(
          first
        );

        const second = new Date(Date.now() - minutes(5));
        await runJobsPass(t.adapter, registry(), { now: () => second });
        expect(await storedTime(t, JOBS_LAST_PASS_STARTED_AT_KEY)).toEqual(
          second
        );
      });

      it("records it when the drain secret pulls the trigger", async () => {
        const t = await boot(dialect);
        const before = Date.now();
        expect(
          await pullTrigger({ authorization: `Bearer ${DRAIN_SECRET}` })
        ).toBe(200);
        const at = await storedTime(t, JOBS_LAST_PASS_STARTED_AT_KEY);
        expect(at).not.toBeNull();
        // The stored value is the instant as millisecond ISO text, written
        // after `before` was taken.
        expect(at!.getTime()).toBeGreaterThanOrEqual(before);
      });

      it("records it when a signed-in person who may manage background jobs pulls it", async () => {
        const t = await boot(dialect);
        const operator = await userWhoMay(t, "operator", "manage", [
          "background-jobs",
        ]);
        const token = await signAccessToken(
          buildClaims({
            userId: operator,
            email: `${operator}@example.test`,
            name: operator,
            image: null,
            roleIds: [],
            sessionEpoch: 0,
          }),
          process.env.NEXTLY_SECRET!
        );
        const before = Date.now();
        expect(await pullTrigger({ cookie: `nextly_session=${token}` })).toBe(
          200
        );
        const at = await storedTime(t, JOBS_LAST_PASS_STARTED_AT_KEY);
        expect(at).not.toBeNull();
        expect(at!.getTime()).toBeGreaterThanOrEqual(before);
      });

      it("records nothing for a job run on demand", async () => {
        const t = await boot(dialect);
        const { id } = await queueJob(t, new Date());
        const result = await runJobNow(t.adapter, registry(), id);
        // The control: the job did run, so the pass had every chance to
        // record a start and did not.
        expect(result).toMatchObject({ claimed: 1, done: 1 });
        expect(
          (await meta(t).getEntry(JOBS_LAST_PASS_STARTED_AT_KEY)).present
        ).toBe(false);
      });
    });

    describe("the site's first start", () => {
      it("is written once and kept across later starts", async () => {
        const t = await boot(dialect);
        const first = new Date("2026-01-01T09:00:00.000Z");
        await recordSiteFirstStarted(meta(t), first);
        await recordSiteFirstStarted(
          meta(t),
          new Date("2026-03-01T09:00:00.000Z")
        );
        expect(await storedTime(t, SITE_FIRST_STARTED_AT_KEY)).toEqual(first);
      });

      it("is written by the start's own tasks, and a later start keeps it", async () => {
        const t = await boot(dialect);
        expect(
          (await meta(t).getEntry(SITE_FIRST_STARTED_AT_KEY)).present
        ).toBe(false);
        const before = Date.now();
        await runPostInitTasks();
        const written = await storedTime(t, SITE_FIRST_STARTED_AT_KEY);
        expect(written).not.toBeNull();
        expect(written!.getTime()).toBeGreaterThanOrEqual(before);

        await runPostInitTasks();
        expect(await storedTime(t, SITE_FIRST_STARTED_AT_KEY)).toEqual(written);
      });
    });

    describe("the loader, with no runner at all", () => {
      it("says late for a job due for over 15 minutes, never having run", async () => {
        const t = await boot(dialect);
        const now = new Date();
        await queueJob(t, new Date(now.getTime() - minutes(20)));

        expect(
          await readScheduledWorkState(t.adapter, {
            now,
            runMode: "production",
          })
        ).toEqual({
          level: "late",
          lastPassStartedAt: null,
          overdueReleases: 0,
        });
      });

      it("says nothing for a job queued a moment ago", async () => {
        const t = await boot(dialect);
        const now = new Date();
        await queueJob(t, new Date(now.getTime() - minutes(1)));
        expect(
          (
            await readScheduledWorkState(t.adapter, {
              now,
              runMode: "production",
            })
          ).level
        ).toBe("none");
      });

      it("says nothing for an old job due only 5 minutes ago, by its schedule or its retry, and late once that is 15 minutes", async () => {
        const t = await boot(dialect);
        const now = new Date();
        // Created 20 minutes ago, scheduled for 5 minutes ago.
        await queueJob(
          t,
          new Date(now.getTime() - minutes(20)),
          new Date(now.getTime() - minutes(5))
        );
        // Created 30 minutes ago, its retry due 5 minutes ago.
        const retried = await queueJob(
          t,
          new Date(now.getTime() - minutes(30))
        );
        await t.adapter.update(
          "nextly_jobs",
          { next_attempt_at: new Date(now.getTime() - minutes(5)) },
          { and: [{ column: "id", op: "=", value: retried.id }] }
        );
        const read = async (at: Date) =>
          (
            await readScheduledWorkState(t.adapter, {
              now: at,
              runMode: "production",
            })
          ).level;

        expect(await read(now)).toBe("none");
        // The control: eleven minutes on, both have been due for 16.
        expect(await read(new Date(now.getTime() + minutes(11)))).toBe("late");
      });

      it("says not running for an overdue release and an overdue single-document schedule, with an empty jobs queue", async () => {
        const t = await boot(dialect);
        const now = new Date();
        await scheduled(t, "release", new Date(now.getTime() - minutes(30)));
        await scheduled(t, "single", new Date(now.getTime() - minutes(30)));
        // Not yet overdue: inside the releases domain's ten minutes.
        await scheduled(t, "release", new Date(now.getTime() - minutes(2)));

        expect(
          await readScheduledWorkState(t.adapter, {
            now,
            runMode: "production",
          })
        ).toEqual({
          level: "not-running",
          lastPassStartedAt: null,
          overdueReleases: 2,
        });
      });

      it("gives a new site its grace, read from the stored first start", async () => {
        const t = await boot(dialect);
        const now = new Date();
        await scheduled(t, "release", new Date(now.getTime() - minutes(30)));
        await recordSiteFirstStarted(
          meta(t),
          new Date(now.getTime() - minutes(59))
        );
        expect(
          (
            await readScheduledWorkState(t.adapter, {
              now,
              runMode: "production",
            })
          ).level
        ).toBe("none");
      });

      it("stops reporting once a pass has started and nothing due is left over", async () => {
        const t = await boot(dialect);
        const now = new Date();
        await queueJob(t, new Date(now.getTime() - minutes(20)));
        const read = (at: Date) =>
          readScheduledWorkState(t.adapter, {
            now: at,
            runMode: "production",
          });
        expect((await read(now)).level).toBe("late");

        await runJobsPass(t.adapter, registry(), { now: () => now });
        expect(await read(now)).toEqual({
          level: "none",
          lastPassStartedAt: now,
          overdueReleases: 0,
        });
        // Twenty minutes on, with no pass since: nothing is due, so nothing
        // is reported, as the pass ran the job that was.
        expect((await read(new Date(now.getTime() + minutes(20)))).level).toBe(
          "none"
        );
      });

      it("says nothing under next dev's mode flag, and the same database is reported outside it", async () => {
        const t = await boot(dialect);
        const now = new Date();
        await scheduled(t, "release", new Date(now.getTime() - minutes(30)));

        vi.stubEnv("NODE_ENV", "development");
        expect((await readScheduledWorkState(t.adapter, { now })).level).toBe(
          "none"
        );
        vi.stubEnv("NODE_ENV", "production");
        expect((await readScheduledWorkState(t.adapter, { now })).level).toBe(
          "not-running"
        );
        // Nor is a test run, or a server started without the flag, `next dev`.
        vi.stubEnv("NODE_ENV", "test");
        expect((await readScheduledWorkState(t.adapter, { now })).level).toBe(
          "not-running"
        );
      });
    });
  }
);
