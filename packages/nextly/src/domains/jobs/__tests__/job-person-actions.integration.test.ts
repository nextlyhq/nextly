/**
 * A person's Retry and Cancel on a background job, against a real database and
 * the real runner, through the Direct API and the REST routes.
 *
 * Retry queues the same job again (same id, input and run-as person) with a
 * fresh set of attempts, and the runner then runs it to done; it is refused
 * while the run-as person is deactivated. Cancel ends a waiting job, which no
 * pass then starts, and races a claim with exactly one winner; on a running
 * job it starts no further attempt, a success staying a success and a failure
 * ending Cancelled; on a failed job it fixes the failure alert. A recurring
 * sweep is refused. Who acted, and when, is kept on the job and listed. Both
 * doors give the same answers, and refuse a caller who may not manage
 * background jobs before anything changes.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import type { NoticesService } from "../../notices/notices-service";
import { setActive } from "../../releases/__tests__/helpers/live-author";
import { nextly as directApi } from "../../../direct-api/nextly";
import { erasePersonFromJobActions } from "../erase-person-from-job-actions";
import {
  JOB_FAILED_NOTICE,
  failedWorkSubject,
  jobFailureAlerts,
  jobFailureOccurrence,
  jobOfOccurrence,
  type JobFailureAlerts,
} from "../job-failed-notice";
import { readPersonActions } from "../job-person-action-record";
import {
  installedJobPersonActionDeps,
  retryJob,
  cancelJob,
  type JobPersonActionDeps,
} from "../job-person-actions";
import { JobRegistry, defineJob } from "../job-registry";
import { databaseRunAs } from "../job-run-as";
import { JobsRepository, type JobRow } from "../jobs-repository";
import { runJobNow, sweepDedupeKey } from "../jobs-runner";
import { runJobs, type JobsStore } from "../run-jobs";

let current: TestNextly | undefined;
let seq = 0;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  return current;
}

/** The installed registry, which the rule and the runner both read. */
function registry(): JobRegistry {
  return container.get<JobRegistry>("jobRegistry");
}

/**
 * A job type of this test's own: it fails while `control.fail` is true, and
 * waits for `control.gate` when one is set, telling `control.started` it is
 * running. Each id it ran as is kept, to show a retry runs the SAME job.
 */
function kind(maxAttempts = 1) {
  seq += 1;
  const slug = `test:person-actions-${seq}`;
  const control: {
    fail: boolean;
    ran: string[];
    gate?: Promise<void>;
    started?: () => void;
    /** The error it fails with, when not the default one. */
    error?: string;
  } = { fail: true, ran: [] };
  registry().register(
    defineJob({
      slug,
      handler: async (_input, context) => {
        control.ran.push(context.jobId);
        control.started?.();
        if (control.gate) await control.gate;
        if (control.fail) {
          throw new Error(control.error ?? "the provider refused it");
        }
      },
      retry: { maxAttempts },
    })
  );
  return { slug, control };
}

/** Queue one job of `slug`, due now unless `runAt` says otherwise. */
async function queue(
  t: TestNextly,
  slug: string,
  opts: { runAt?: Date; runAs?: string; dedupeKey?: string } = {}
): Promise<string> {
  const { id } = await new JobsRepository(t.adapter).enqueue({
    slug,
    input: { n: 1 },
    runAt: opts.runAt ?? null,
    runAsUserId: opts.runAs ?? null,
    dedupeKey: opts.dedupeKey ?? null,
    now: new Date(),
  });
  return id;
}

/** The stored job, which must exist. */
async function stored(t: TestNextly, id: string): Promise<JobRow> {
  const job = await new JobsRepository(t.adapter).findById(id);
  if (job === null) throw new Error(`job ${id} is gone`);
  return job;
}

/** Run the job now through the real runner. */
function run(t: TestNextly, id: string) {
  return runJobNow(t.adapter, registry(), id);
}

/**
 * The person who may manage background jobs, and receives system alerts so
 * failed jobs' alerts reach them too, and one who may do neither.
 */
async function people(t: TestNextly) {
  seq += 1;
  const operator = await userWhoMay(t, `operator-${seq}`, "manage", [
    "background-jobs",
  ]);
  await grantTo(t, operator, "receive", ["system-alerts"]);
  const editor = await userWhoMay(t, `editor-${seq}`, "read", ["media"]);
  return { operator, editor };
}

/** As `userId`, checked as a person is. */
const as = (userId: string) => ({
  user: { id: userId },
  overrideAccess: false as const,
});

/** A session cookie for `userId`. */
async function sessionOf(userId: string): Promise<Record<string, string>> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.test`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  return { cookie: `nextly_session=${token}` };
}

/** POST a person action through the real route handlers. */
async function post(
  path: string[],
  headers: Record<string, string>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await createDynamicHandlers().POST(
    new Request(`http://localhost/api/${path.join("/")}`, {
      method: "POST",
      headers: { origin: "http://localhost", ...headers },
    }),
    { params: Promise.resolve({ params: path }) }
  );
  const text = await response.text();
  return {
    status: response.status,
    body: (text.length > 0 ? JSON.parse(text) : {}) as Record<string, unknown>,
  };
}

/** Who holds an open failure alert about this job. */
async function openAlertsFor(t: TestNextly, jobId: string): Promise<number> {
  return (await failureItemsOf(t, jobId)).filter(item => item.open).length;
}

/**
 * Every failure alert item about this job, open or fixed: one per person per
 * failure, each failure named by the job and when it failed.
 */
async function failureItemsOf(
  t: TestNextly,
  jobId: string
): Promise<
  { subjectId: string; occurrence: string; open: boolean; error: unknown }[]
> {
  const rows = await t.adapter.select<{
    subjectId: unknown;
    occurrence: unknown;
    resolvedAt: unknown;
    data: unknown;
  }>(NOTICES_TABLE, {
    columns: ["subjectId", "occurrence", "resolvedAt", "data"],
    where: {
      and: [{ column: "kind", op: "=", value: JOB_FAILED_NOTICE.key }],
    },
  });
  return rows
    .map(row => ({
      subjectId: String(row.subjectId),
      occurrence: String(row.occurrence),
      open: row.resolvedAt === null,
      // The snapshot: JSON text on SQLite, a value elsewhere.
      error: (
        (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as {
          error?: unknown;
        }
      ).error,
    }))
    .filter(item => jobOfOccurrence(item.occurrence) === jobId);
}

/** Every failure alert item about this job, open or fixed. */
async function alertsFor(t: TestNextly, jobId: string): Promise<number> {
  return (await failureItemsOf(t, jobId)).length;
}

/** A read of the person's Inbox, which settles open alerts as every read does. */
function readInbox(userId: string) {
  return container.get<NoticesService>("noticesService").find({ userId });
}

/**
 * The rule's deps with one competing write landed just before the rule's own
 * first write: `before` runs once, when the rule opens the transaction it
 * writes in, after its read of the job. What happens when two requests
 * interleave, made deterministic.
 */
function interleaved(before: () => Promise<unknown>): JobPersonActionDeps {
  const deps = installedJobPersonActionDeps();
  let fired = false;
  const db = new Proxy(deps.db, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return async (...args: Parameters<typeof target.transaction>) => {
          if (!fired) {
            fired = true;
            await before();
          }
          return target.transaction(...args);
        };
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...deps, db };
}

/** The real repository as a runner's store, with `over` swapped in. */
function storeOf(t: TestNextly, over: Partial<JobsStore> = {}): JobsStore {
  const repo = new JobsRepository(t.adapter);
  return {
    findDue: input => repo.findDue(input),
    claimForRun: (...a) => repo.claimForRun(...a),
    markAttempt: (...a) => repo.markAttempt(...a),
    finalizeOutcome: input => repo.finalizeOutcome(input),
    renewLease: (...a) => repo.renewLease(...a),
    confirmStart: (...a) => repo.confirmStart(...a),
    cancelBeforeStart: input => repo.cancelBeforeStart(input),
    ...over,
  };
}

/** One pass through the real runner, over `store`, with the given alerts. */
function pass(
  t: TestNextly,
  store: JobsStore,
  failureAlerts = jobFailureAlerts(undefined),
  now?: () => Date
) {
  return runJobs({
    store,
    registry: registry(),
    runAs: databaseRunAs(t.adapter),
    contentApi: directApi,
    failureAlerts,
    ...(now === undefined ? {} : { now }),
  });
}

describe.each(getConfiguredTestDialects())(
  "a person's Retry and Cancel (%s)",
  dialect => {
    describe("Retry", () => {
      it("queues the same job again with fresh attempts, due at once, and the runner runs it to done", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug, { runAs: operator });
        await run(t, id);
        expect(await stored(t, id)).toMatchObject({
          state: "failed",
          attemptCount: 1,
        });

        control.fail = false;
        const { item } = await t.nextly.jobs.retry({ id, ...as(operator) });
        expect(item).toMatchObject({
          id,
          state: "pending",
          status: "waiting",
          attemptCount: 0,
          lastError: null,
          nextAttemptAt: null,
        });
        const job = await stored(t, id);
        // Same input and run-as person: the same job, not a copy.
        expect(job.input).toEqual({ n: 1 });
        expect(job.runAsUserId).toBe(operator);

        expect(await run(t, id)).toMatchObject({ claimed: 1, done: 1 });
        expect((await stored(t, id)).state).toBe("done");
        // Every attempt, before and after the retry, ran as the one job id.
        expect(control.ran).toEqual([id, id]);
      });

      it("is refused, and changes nothing, while the run-as person is deactivated", async () => {
        const t = await boot(dialect);
        const { operator, editor } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug, { runAs: editor });
        await run(t, id);
        // The control: the job failed for its handler, not for its person.
        expect(control.ran).toEqual([id]);
        await setActive(t, editor, false);

        await expect(
          t.nextly.jobs.retry({ id, ...as(operator) })
        ).rejects.toMatchObject({
          code: "CONFLICT",
          publicMessage: expect.stringContaining("deactivated"),
        });
        expect(await stored(t, id)).toMatchObject({
          state: "failed",
          attemptCount: 1,
          personActions: null,
        });
      });

      it("answers a repeated Retry as the first, with no second record", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        await t.nextly.jobs.retry({ id, ...as(operator) });
        const again = await t.nextly.jobs.retry({ id, ...as(operator) });
        expect(again.message).toBe(
          "This job is already queued or running again."
        );
        expect(again.item.personActions).toHaveLength(1);
      });

      it("is refused for a job that is not failed", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await expect(
          t.nextly.jobs.retry({ id, ...as(operator) })
        ).rejects.toMatchObject({ code: "CONFLICT" });
      });
      it("is refused for each of the site's recurring sweeps, even a failed one, saying it runs on every pass", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const sweeps = registry().sweeps();
        // The control: the installed registry has sweeps, among them the
        // releases drain, so the loop below is not satisfied by absence.
        expect(sweeps.map(sweep => sweep.slug)).toContain("releases:drain");
        const repo = new JobsRepository(t.adapter);
        for (const sweep of sweeps) {
          const { id } = await repo.enqueue({
            slug: sweep.slug,
            input: null,
            runAt: null,
            runAsUserId: null,
            dedupeKey: sweepDedupeKey(sweep.slug),
            now: new Date(),
          });
          // Failed for good, so a refusal is the sweep's, not its state's.
          const at = new Date();
          await repo.claim(id, "runner", at, 30_000);
          await repo.finalize({
            id,
            runnerId: "runner",
            outcome: "failed",
            nextAttemptAt: null,
            lastError: "down",
            now: at,
          });
          expect((await stored(t, id)).state).toBe("failed");
          await expect(
            t.nextly.jobs.retry({ id, ...as(operator) })
          ).rejects.toMatchObject({
            code: "CONFLICT",
            publicMessage: expect.stringContaining(
              "runs automatically on every pass"
            ),
          });
          expect(await stored(t, id)).toMatchObject({
            state: "failed",
            personActions: null,
          });
        }
      });
    });

    describe("Cancel", () => {
      it("ends a waiting job as Cancelled, and no pass starts it", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug, {
          runAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        });

        // The control: an uncancelled job on the same schedule, which a pass
        // past that schedule finds due and runs.
        const twin = await queue(t, slug, {
          runAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        });

        const { item } = await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(item).toMatchObject({ state: "cancelled", status: "cancelled" });

        // Past both jobs' schedule, so only the state keeps the cancelled one
        // from running.
        const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
        const repo = new JobsRepository(t.adapter);
        expect(
          (await repo.findDue({ now: later, limit: 10 })).map(job => job.id)
        ).toEqual([twin]);
        expect(
          await runJobNow(t.adapter, registry(), id, { now: () => later })
        ).toMatchObject({ claimed: 0 });
        expect(control.ran).toEqual([]);
        expect(
          await runJobNow(t.adapter, registry(), twin, { now: () => later })
        ).toMatchObject({ claimed: 1 });
        expect(control.ran).toEqual([twin]);
        expect((await stored(t, id)).state).toBe("cancelled");
      });

      it("lets exactly one of a cancel's write and a claim win, whichever lands first", async () => {
        // The interleaving the race above can't force: both have read the job
        // as waiting, and then one writes. The cancel's write names the free
        // lease it read, so a claim that landed first makes it match nothing,
        // and a cancel that landed first leaves nothing to claim.
        const t = await boot(dialect);
        const { slug } = kind();
        const repo = new JobsRepository(t.adapter);
        const cancelWrite = (id: string) =>
          repo.cancelNotRunning({
            id,
            from: "pending",
            personActions: "[]",
            readPersonActions: null,
            now: new Date(),
          });

        const claimedFirst = await queue(t, slug);
        expect(
          await repo.claim(claimedFirst, "runner", new Date(), 30_000)
        ).not.toBeNull();
        expect(await cancelWrite(claimedFirst)).toBe(false);
        expect((await stored(t, claimedFirst)).state).toBe("pending");

        const cancelledFirst = await queue(t, slug);
        expect(await cancelWrite(cancelledFirst)).toBe(true);
        expect(
          await repo.claim(cancelledFirst, "runner", new Date(), 30_000)
        ).toBeNull();
        expect((await stored(t, cancelledFirst)).state).toBe("cancelled");
      });

      for (const outcome of ["fails", "succeeds"] as const) {
        it(`starts no further attempt on a running job, whose attempt then ${outcome}`, async () => {
          const t = await boot(dialect);
          const { operator } = await people(t);
          // Three attempts, so a failure would otherwise be retried.
          const { slug, control } = kind(3);
          control.fail = outcome === "fails";
          let release = () => {};
          control.gate = new Promise<void>(resolve => {
            release = resolve;
          });
          const started = new Promise<void>(resolve => {
            control.started = resolve;
          });
          const id = await queue(t, slug);

          const running = run(t, id);
          await started;
          const { item, message } = await t.nextly.jobs.cancel({
            id,
            ...as(operator),
          });
          expect(message).toContain("Cancel requested");
          expect(item).toMatchObject({ status: "running" });
          expect(item.cancelRequestedAt).not.toBeNull();
          release();
          const result = await running;

          const job = await stored(t, id);
          if (outcome === "fails") {
            expect(result).toMatchObject({ cancelled: 1, retried: 0 });
            expect(job.state).toBe("cancelled");
            expect(job.lastError).toContain("refused");
          } else {
            expect(result).toMatchObject({ done: 1 });
            expect(job.state).toBe("done");
            // The cancel it outlived leaves no mark behind.
            expect(job.cancelRequestedAt).toBeNull();
          }
          // No further attempt: a later run finds nothing to start.
          expect(await run(t, id)).toMatchObject({ claimed: 0 });
          expect(control.ran).toEqual([id]);
        });
      }

      it("ends a failed job as Cancelled, kept with its last error", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);

        const { item } = await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(item).toMatchObject({ state: "cancelled", status: "cancelled" });
        expect(item.lastError).toContain("refused");
        // A repeat changes nothing and records nothing more.
        const again = await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(again.message).toBe("This job is already cancelled.");
        expect(again.item.personActions).toHaveLength(1);
      });

      it("is refused for a finished job", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        control.fail = false;
        const id = await queue(t, slug);
        await run(t, id);
        await expect(
          t.nextly.jobs.cancel({ id, ...as(operator) })
        ).rejects.toMatchObject({ code: "CONFLICT" });
      });

      it("is refused for each of the site's recurring sweeps, saying it runs on every pass", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const sweeps = registry().sweeps();
        // The control: the installed registry has sweeps, among them the
        // releases drain, so the loop below is not satisfied by absence.
        expect(sweeps.map(sweep => sweep.slug)).toContain("releases:drain");
        const repo = new JobsRepository(t.adapter);
        for (const sweep of sweeps) {
          const { id } = await repo.enqueue({
            slug: sweep.slug,
            input: null,
            runAt: null,
            runAsUserId: null,
            dedupeKey: sweepDedupeKey(sweep.slug),
            now: new Date(),
          });
          await expect(
            t.nextly.jobs.cancel({ id, ...as(operator) })
          ).rejects.toMatchObject({
            code: "CONFLICT",
            publicMessage: expect.stringContaining(
              "runs automatically on every pass"
            ),
          });
          expect((await stored(t, id)).state).toBe("pending");
        }
      });
    });

    describe("the failure alert", () => {
      it("stays open while a retried job waits, and closes when it succeeds", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug, { dedupeKey: `order-${seq}` });
        await run(t, id);
        expect(await openAlertsFor(t, id)).toBe(1);

        await t.nextly.jobs.retry({ id, ...as(operator) });
        // A read settles open alerts; the retried job is not done yet.
        await readInbox(operator);
        expect(await openAlertsFor(t, id)).toBe(1);

        control.fail = false;
        await run(t, id);
        // Closed by the runner's own finish, before any read.
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("shows a job that is retried and fails for good again once, with its newest error", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug, { dedupeKey: `order-${seq}` });
        control.error = "the first error";
        await run(t, id);
        await t.nextly.jobs.retry({ id, ...as(operator) });
        control.error = "the second error";
        await run(t, id);
        expect((await stored(t, id)).state).toBe("failed");
        // One person (the operator; there is no super admin here): an item
        // per failure, of which only the newest is open.
        const items = await failureItemsOf(t, id);
        expect(items).toHaveLength(2);
        expect(items.filter(item => item.open)).toMatchObject([
          { error: "the second error" },
        ]);
      });

      it("closes when the failed job is cancelled", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        expect(await openAlertsFor(t, id)).toBe(1);

        await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("raises none, and closes the earlier one, when a retried job's running attempt fails after a cancel", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        await t.nextly.jobs.retry({ id, ...as(operator) });
        let release = () => {};
        control.gate = new Promise<void>(resolve => {
          release = resolve;
        });
        const started = new Promise<void>(resolve => {
          control.started = resolve;
        });
        const running = run(t, id);
        await started;
        await t.nextly.jobs.cancel({ id, ...as(operator) });
        release();
        await running;

        expect((await stored(t, id)).state).toBe("cancelled");
        expect(await alertsFor(t, id)).toBe(1);
        expect(await openAlertsFor(t, id)).toBe(0);
      });
    });

    describe("orderings made deterministic", () => {
      it("starts no handler when a cancel lands after the claim, charges no attempt, and closes the alert", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        expect(await openAlertsFor(t, id)).toBe(1);
        await t.nextly.jobs.retry({ id, ...as(operator) });
        const repo = new JobsRepository(t.adapter);
        const ranBefore = control.ran.length;

        const result = await pass(
          t,
          storeOf(t, {
            // The cancel lands here: claimed, attempt marked, handler not
            // started yet.
            confirmStart: async (...a) => {
              await t.nextly.jobs.cancel({ id, ...as(operator) });
              return repo.confirmStart(...a);
            },
          })
        );

        expect(control.ran).toHaveLength(ranBefore);
        expect(result).toMatchObject({ cancelled: 1, done: 0, retried: 0 });
        const job = await stored(t, id);
        expect(job.state).toBe("cancelled");
        // The retry reset the count to 0; the attempt that never ran isn't
        // charged.
        expect(job.attemptCount).toBe(0);
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("closes a retried job's alert when a claim finishes its cancel after its runner died", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        expect(await openAlertsFor(t, id)).toBe(1);
        await t.nextly.jobs.retry({ id, ...as(operator) });

        // A runner claims it, a person cancels it while it runs, and that
        // runner dies without recording anything.
        const repo = new JobsRepository(t.adapter);
        expect(
          await repo.claim(id, "dead-runner", new Date(), 30_000)
        ).not.toBeNull();
        await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect((await stored(t, id)).cancelRequestedAt).not.toBeNull();

        // The next pass, after the dead runner's lease lapsed.
        const later = new Date(Date.now() + 60_000);
        const result = await pass(t, storeOf(t), undefined, () => later);

        expect(result).toMatchObject({ cancelled: 1, claimed: 0 });
        expect((await stored(t, id)).state).toBe("cancelled");
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("leaves no alert open when a cancel lands between the failure's write and its alert", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        const real = jobFailureAlerts(undefined);

        await pass(t, storeOf(t), {
          ...real,
          failed: async (job, lastError, failedAt) => {
            await t.nextly.jobs.cancel({ id, ...as(operator) });
            await real.failed(job, lastError, failedAt);
          },
        });

        expect((await stored(t, id)).state).toBe("cancelled");
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("finishes a cancel in the claim, for a job whose runner stopped after the cancel", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        const repo = new JobsRepository(t.adapter);
        await repo.claim(id, "stopped-runner", new Date(), 30_000);
        await t.nextly.jobs.cancel({ id, ...as(operator) });

        const later = new Date(Date.now() + 60_000);
        const found = await repo.claimForRun(id, "next-runner", later, 30_000);
        expect(found.kind).toBe("cancelled");
        expect(await stored(t, id)).toMatchObject({
          state: "cancelled",
          lockedBy: null,
        });
      });

      it("cancels a waiting job whose lease lapsed while it still names the old runner", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        const repo = new JobsRepository(t.adapter);
        // A claim an hour ago whose runner never came back.
        await repo.claim(
          id,
          "gone-runner",
          new Date(Date.now() - 3_600_000),
          1_000
        );
        expect((await stored(t, id)).lockedBy).toBe("gone-runner");

        const { message } = await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(message).toContain("Job cancelled");
        expect(await stored(t, id)).toMatchObject({
          state: "cancelled",
          lockedBy: null,
          lockedUntil: null,
          cancelRequestedAt: null,
        });
      });

      it("answers a Retry that another Retry beat to the write as already queued, recording one action", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        const repo = new JobsRepository(t.adapter);
        // The other person's Retry lands between this one's read and write.
        const deps = interleaved(() =>
          repo.requeueFailed({
            id,
            dedupeKey: null,
            readPersonActions: null,
            personActions: JSON.stringify([
              { action: "retry", at: new Date().toISOString(), by: null },
            ]),
            now: new Date(),
          })
        );

        const { message, job } = await retryJob(deps, {
          id,
          caller: null,
          actor: { type: "user", id: operator },
        });
        expect(message).toBe("This job is already queued or running again.");
        expect(job.state).toBe("pending");
        expect(JSON.parse(job.personActions ?? "[]")).toHaveLength(1);
      });

      it("cancels a job whose attempt was recorded between Cancel's read and its mark", async () => {
        const t = await boot(dialect);
        const { slug } = kind(3);
        const id = await queue(t, slug);
        const repo = new JobsRepository(t.adapter);
        await repo.claim(id, "runner-x", new Date(), 30_000);
        // Cancel reads a running job; the runner records a retry, clearing
        // the lease, before the mark is written.
        const deps = interleaved(() =>
          repo.finalizeOutcome({
            id,
            runnerId: "runner-x",
            outcome: "retry",
            nextAttemptAt: new Date(Date.now() + 60_000),
            lastError: "blip",
            now: new Date(),
          })
        );

        const { message } = await cancelJob(deps, {
          id,
          caller: null,
          actor: undefined,
        });
        expect(message).toContain("Job cancelled");
        expect(await stored(t, id)).toMatchObject({
          state: "cancelled",
          cancelRequestedAt: null,
        });
      });
    });

    describe("review round 2 orderings", () => {
      it("keeps the alert open when a Retry lands while it is recorded, until the retried job succeeds", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug);
        const real = container.get<NoticesService>("noticesService");
        let retried = false;
        // The notices service, with a person's Retry landing right after the
        // alert is written and before its check that the failure is not over.
        const wrapped = new Proxy(real, {
          get(target, prop, receiver) {
            if (prop === "recordForAudience") {
              return async (
                ...args: Parameters<typeof target.recordForAudience>
              ) => {
                const written = await target.recordForAudience(...args);
                if (!retried) {
                  retried = true;
                  await t.nextly.jobs.retry({ id, ...as(operator) });
                }
                return written;
              };
            }
            const value: unknown = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        container.register("noticesService", () => wrapped);
        try {
          await run(t, id);
        } finally {
          container.register("noticesService", () => real);
        }

        expect(retried).toBe(true);
        expect((await stored(t, id)).state).toBe("pending");
        expect(await openAlertsFor(t, id)).toBe(1);

        control.fail = false;
        await run(t, id);
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      /** A failed job whose history names `person`, by stored text. */
      async function failedNaming(t: TestNextly, person: string) {
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        await t.adapter.update(
          "nextly_jobs",
          {
            person_actions: JSON.stringify([
              {
                action: "retry",
                at: new Date().toISOString(),
                by: { type: "user", id: person, name: "Gone Person" },
              },
            ]),
          },
          { and: [{ column: "id", op: "=", value: id }] }
        );
        return id;
      }

      it("re-reads when an erasure rewrote the history between a Cancel's read and write", async () => {
        const t = await boot(dialect);
        const { operator, editor } = await people(t);
        const id = await failedNaming(t, editor);
        let erased = 0;
        const deps = interleaved(async () => {
          erased = await erasePersonFromJobActions(
            t.adapter.getDrizzle() as never,
            editor,
            t.adapter.dialect
          );
        });

        await cancelJob(deps, {
          id,
          caller: null,
          actor: { type: "user", id: operator },
        });

        // The control: the erasure did land between the two.
        expect(erased).toBe(1);
        const job = await stored(t, id);
        expect(job.state).toBe("cancelled");
        expect(readPersonActions(job.personActions)).toMatchObject([
          { action: "retry", by: { id: null, name: null, erased: true } },
          { action: "cancel", by: { id: operator } },
        ]);
      });

      it("retries the erasure when a Cancel rewrote the history between its read and write", async () => {
        const t = await boot(dialect);
        const { operator, editor } = await people(t);
        const id = await failedNaming(t, editor);
        const pool = t.adapter.getDrizzle() as unknown as {
          update(table: unknown): {
            set(data: unknown): {
              where(condition: unknown): PromiseLike<unknown>;
            };
          };
        };
        let cancelled = false;
        // The pool, with a person's Cancel landing just before the
        // erasure's first write.
        const db = new Proxy(pool, {
          get(target, prop, receiver) {
            if (prop === "update") {
              return (table: unknown) => ({
                set: (data: unknown) => ({
                  where: async (condition: unknown) => {
                    if (!cancelled) {
                      cancelled = true;
                      await t.nextly.jobs.cancel({ id, ...as(operator) });
                    }
                    return target.update(table).set(data).where(condition);
                  },
                }),
              });
            }
            const value: unknown = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });

        const rewritten = await erasePersonFromJobActions(
          db as never,
          editor,
          t.adapter.dialect
        );

        expect(cancelled).toBe(true);
        expect(rewritten).toBe(1);
        const job = await stored(t, id);
        expect(job.state).toBe("cancelled");
        expect(readPersonActions(job.personActions)).toMatchObject([
          { action: "retry", by: { id: null, name: null, erased: true } },
          { action: "cancel", by: { id: operator } },
        ]);
      });
    });

    describe("review round 3", () => {
      it("refuses a session's Retry from a foreign origin before anything changes, and lets the app's origin and an API key through", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const foreign = await queue(t, slug);
        const own = await queue(t, slug);
        const keyed = await queue(t, slug);
        for (const id of [foreign, own, keyed]) await run(t, id);

        const refused = await post(["jobs", foreign, "retry"], {
          ...(await sessionOf(operator)),
          origin: "https://evil.example",
        });
        expect(refused.status).toBe(403);
        expect((refused.body.error as { code?: string }).code).toBe(
          "CSRF_FAILED"
        );
        expect(await stored(t, foreign)).toMatchObject({
          state: "failed",
          personActions: null,
        });

        // The control: the same request from the app's own origin.
        const allowed = await post(
          ["jobs", own, "retry"],
          await sessionOf(operator)
        );
        expect(allowed.status).toBe(200);
        expect((await stored(t, own)).state).toBe("pending");

        // An API key carries no ambient cookie and sends no origin.
        const [manage] = await t.adapter.select<{ id: unknown }>(
          "permissions",
          {
            columns: ["id"],
            where: {
              and: [
                {
                  column: "slug",
                  op: "=",
                  value: "manage-background-jobs",
                },
              ],
            },
          }
        );
        const role = await (
          t.nextly as unknown as {
            roles: {
              create(a: {
                data: Record<string, unknown>;
              }): Promise<{ item: { id: string } }>;
            };
          }
        ).roles.create({
          data: {
            name: `Jobs key ${seq}`,
            slug: `jobs-key-${seq}`,
            permissionIds: [String(manage?.id)],
          },
        });
        const { key } = await (
          t.getService("apiKeyService") as unknown as {
            createApiKey(
              userId: string,
              input: {
                name: string;
                tokenType: string;
                roleId: string;
                expiresIn: string;
              }
            ): Promise<{ key: string }>;
          }
        ).createApiKey(operator, {
          name: "jobs",
          tokenType: "role-based",
          roleId: role.item.id,
          expiresIn: "unlimited",
        });
        const viaKey = await createDynamicHandlers().POST(
          new Request(`http://localhost/api/jobs/${keyed}/retry`, {
            method: "POST",
            headers: { authorization: `Bearer ${key}` },
          }),
          { params: Promise.resolve({ params: ["jobs", keyed, "retry"] }) }
        );
        expect(viaKey.status).toBe(200);
        expect((await stored(t, keyed)).state).toBe("pending");
      });

      it("records a person deleted between the action's read and write as erased, never by name", async () => {
        const t = await boot(dialect);
        const { editor } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        // The person's account is deleted after the action read the job and
        // before it writes.
        const deps = interleaved(() =>
          (
            t.nextly as unknown as {
              users: { delete(a: { id: string }): Promise<unknown> };
            }
          ).users.delete({ id: editor })
        );

        await retryJob(deps, {
          id,
          caller: null,
          actor: { type: "user", id: editor },
        });

        const actions = readPersonActions((await stored(t, id)).personActions);
        expect(actions).toEqual([
          {
            action: "retry",
            at: expect.any(String),
            by: { type: "user", id: null, name: null, erased: true },
          },
        ]);
      });

      it("gives back the attempt when a cancel lands while the run-as person is resolved, and the job stops there", async () => {
        const t = await boot(dialect);
        const { operator, editor } = await people(t);
        const { slug, control } = kind(3);
        const id = await queue(t, slug, { runAs: editor });
        const real = databaseRunAs(t.adapter);

        const result = await runJobs({
          store: storeOf(t),
          registry: registry(),
          runAs: {
            ...real,
            // The cancel lands while the runner resolves who the job runs
            // as, and that person turns out to be deactivated.
            findUser: async userId => {
              await t.nextly.jobs.cancel({ id, ...as(operator) });
              const user = await real.findUser(userId);
              return user === null ? null : { ...user, isActive: false };
            },
          },
          contentApi: directApi,
          failureAlerts: jobFailureAlerts(undefined),
        });

        expect(control.ran).toEqual([]);
        expect(result).toMatchObject({ cancelled: 1 });
        expect(await stored(t, id)).toMatchObject({
          state: "cancelled",
          attemptCount: 0,
        });
      });

      it("raises a new open item when a retried job fails for good after its alert was fixed", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const key = `order-${seq}`;
        const { slug, control } = kind();
        const first = await queue(t, slug, { dedupeKey: key });
        await run(t, first);
        // Later work under the same key finishes, fixing the first's alert.
        control.fail = false;
        await run(t, await queue(t, slug, { dedupeKey: key }));
        expect(await openAlertsFor(t, first)).toBe(0);

        control.fail = true;
        await t.nextly.jobs.retry({ id: first, ...as(operator) });
        await run(t, first);

        expect((await stored(t, first)).state).toBe("failed");
        expect(await openAlertsFor(t, first)).toBe(1);
        // The fixed one stays fixed: the new failure is a new item.
        expect(await alertsFor(t, first)).toBe(2);
      });
    });

    describe("review round 4", () => {
      it("leaves a retried job's new failure open when a success that saw its earlier failure reports late", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const key = `order-${seq}`;
        const { slug, control } = kind();
        const a = await queue(t, slug, { dedupeKey: key });
        // A's failures, each at a time of its own.
        const firstAt = new Date(Date.now() + 3_600_000);
        const secondAt = new Date(Date.now() + 7_200_000);
        await pass(t, storeOf(t), undefined, () => firstAt);
        const first = jobFailureOccurrence(a, firstAt);
        expect(await failureItemsOf(t, a)).toMatchObject([
          { occurrence: first, open: true },
        ]);

        // B, the same work, succeeds. Its finish lands and frees the key;
        // before B tells the alert, A is retried and fails for good again.
        control.fail = false;
        const b = await queue(t, slug, { dedupeKey: key });
        const repo = new JobsRepository(t.adapter);
        const store = storeOf(t, {
          finalizeOutcome: async input => {
            const recorded = await repo.finalizeOutcome(input);
            if (input.id === b) {
              control.fail = true;
              await t.nextly.jobs.retry({ id: a, ...as(operator) });
              // Its new failure, after the first.
              await pass(t, storeOf(t), undefined, () => secondAt);
            }
            return recorded;
          },
        });
        await pass(t, store);

        expect((await stored(t, b)).state).toBe("done");
        expect((await stored(t, a)).state).toBe("failed");
        const items = await failureItemsOf(t, a);
        // A's new failure stays open; only the one B saw is fixed.
        expect(items.filter(item => item.open)).toHaveLength(1);
        expect(items.find(item => item.occurrence === first)?.open).toBe(false);
      });

      it("keeps a newer failure open when an older one is reported late, fixes the late one, and a success fixes the newer", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug);
        const firstAt = new Date(Date.now() + 3_600_000);
        const secondAt = new Date(Date.now() + 7_200_000);
        const alerts = jobFailureAlerts(undefined);
        // The held report, as the alert's `failed`: it tells whether it was
        // recorded, which this test does not read.
        let late: (() => Promise<boolean | void>) | undefined;
        // The first failure's report, held back until after the second's.
        const holding: JobFailureAlerts = {
          ...alerts,
          failed: async (job, lastError, failedAt) => {
            late = () => alerts.failed(job, lastError, failedAt);
          },
        };
        control.error = "the first error";
        await pass(t, storeOf(t), holding, () => firstAt);
        await t.nextly.jobs.retry({ id, ...as(operator) });
        control.error = "the second error";
        await pass(t, storeOf(t), alerts, () => secondAt);
        expect(late).toBeDefined();
        await late?.();

        const items = await failureItemsOf(t, id);
        expect(items).toHaveLength(2);
        expect(
          items.find(
            item => item.occurrence === jobFailureOccurrence(id, secondAt)
          )
        ).toMatchObject({ open: true, error: "the second error" });
        expect(
          items.find(
            item => item.occurrence === jobFailureOccurrence(id, firstAt)
          )
        ).toMatchObject({ open: false, error: "the first error" });

        await t.nextly.jobs.retry({ id, ...as(operator) });
        control.fail = false;
        await run(t, id);
        expect(await alertsFor(t, id)).toBe(2);
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("closes an item named by the job alone, from before the time was in the name", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug, control } = kind();
        const id = await queue(t, slug);
        // Failed with no alert recorded; then one in the earlier shape.
        await pass(t, storeOf(t), {
          ...jobFailureAlerts(undefined),
          failed: async () => {},
        });
        await container
          .get<NoticesService>("noticesService")
          .recordForAudience({
            kind: JOB_FAILED_NOTICE,
            subjectId: failedWorkSubject({ id, slug, dedupeKey: null }),
            occurrence: id,
            data: { slug, error: "the provider refused it" },
            actor: null,
          });
        expect(await failureItemsOf(t, id)).toMatchObject([
          { occurrence: id, open: true },
        ]);

        await t.nextly.jobs.retry({ id, ...as(operator) });
        control.fail = false;
        await run(t, id);
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("records a retried job's new failure under its first failure's subject when it holds no key", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const key = `order-${seq}`;
        const { slug } = kind();
        const id = await queue(t, slug, { dedupeKey: key });
        await run(t, id);
        // A failure from before the released key was kept: the retried job
        // has no key to take back.
        await t.adapter.update(
          "nextly_jobs",
          { released_dedupe_key: null },
          { and: [{ column: "id", op: "=", value: id }] }
        );
        await t.nextly.jobs.retry({ id, ...as(operator) });
        expect((await stored(t, id)).dedupeKey).toBeNull();
        await run(t, id);

        const work = failedWorkSubject({ id, slug, dedupeKey: key });
        const items = await failureItemsOf(t, id);
        expect(items).toHaveLength(2);
        expect(items.map(item => item.subjectId)).toEqual([work, work]);
      });

      it("ends a marked job whose lease ran out as cancelled on a second Cancel, recording no second entry", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind(3);
        const id = await queue(t, slug);
        const repo = new JobsRepository(t.adapter);
        await repo.claim(id, "runner-x", new Date(), 30_000);
        const first = await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(first.message).toContain("Cancel requested");
        // A repeat while the lease is live changes nothing.
        const repeat = await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(repeat.message).toBe(
          "Cancel is already requested for this job."
        );
        expect(
          readPersonActions((await stored(t, id)).personActions)
        ).toHaveLength(1);

        // The runner stopped without recording anything; its lease ran out.
        const later = new Date(Date.now() + 60_000);
        const settled = await cancelJob(
          { ...installedJobPersonActionDeps(), now: () => later },
          { id, caller: null, actor: { type: "user", id: operator } }
        );
        expect(settled.message).toContain("Job cancelled");
        const job = await stored(t, id);
        expect(job.state).toBe("cancelled");
        expect(readPersonActions(job.personActions)).toHaveLength(1);

        // The control: a first Cancel of an unmarked job whose lease ran out
        // is recorded.
        const other = await queue(t, slug);
        await repo.claim(other, "runner-y", new Date(), 30_000);
        await cancelJob(
          { ...installedJobPersonActionDeps(), now: () => later },
          { id: other, caller: null, actor: { type: "user", id: operator } }
        );
        const otherJob = await stored(t, other);
        expect(otherJob.state).toBe("cancelled");
        expect(readPersonActions(otherJob.personActions)).toHaveLength(1);
      });

      it("cancels at once when the lease runs out while who acted is read", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind(3);
        const id = await queue(t, slug);
        const claimed = await new JobsRepository(t.adapter).claim(
          id,
          "runner-x",
          new Date(),
          30_000
        );
        const leaseEnds = claimed?.lockedUntil;
        if (leaseEnds == null) throw new Error("the job was not claimed");
        let clock = new Date();
        const deps = installedJobPersonActionDeps();
        // The action's read of who acted is slow: the lease runs out during it.
        const slowWhoActed = <T extends object>(tx: T): T =>
          new Proxy(tx, {
            get(target, prop, receiver) {
              const value: unknown = Reflect.get(target, prop, receiver);
              if (prop !== "select" || typeof value !== "function") {
                return typeof value === "function" ? value.bind(target) : value;
              }
              return async (table: string, ...rest: unknown[]) => {
                if (table === "users") {
                  clock = new Date(leaseEnds.getTime() + 1_000);
                }
                return (value as (...a: unknown[]) => unknown).call(
                  target,
                  table,
                  ...rest
                );
              };
            },
          });
        const db = new Proxy(deps.db, {
          get(target, prop, receiver) {
            if (prop === "transaction") {
              return (fn: (tx: unknown) => Promise<unknown>) =>
                target.transaction(
                  tx => fn(slowWhoActed(tx as object)) as never
                );
            }
            const value: unknown = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });

        const { message, job } = await cancelJob(
          { ...deps, db, now: () => clock },
          { id, caller: null, actor: { type: "user", id: operator } }
        );
        expect(message).toContain("Job cancelled");
        expect(job.state).toBe("cancelled");
        expect(readPersonActions(job.personActions)).toHaveLength(1);
      });
    });

    describe("review round 5", () => {
      it("answers a Retry with the job it queued, though the job is withdrawn as the Retry commits", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug, { dedupeKey: `order-${seq}` });
        await run(t, id);
        const repo = new JobsRepository(t.adapter);
        const deps = installedJobPersonActionDeps();
        // Work done another way withdraws the waiting job the moment the
        // Retry's transaction commits, before anything else is read.
        let withdrawn = false;
        const db = new Proxy(deps.db, {
          get(target, prop, receiver) {
            if (prop === "transaction") {
              return async (...args: Parameters<typeof target.transaction>) => {
                const out = await target.transaction(...args);
                if (!withdrawn) withdrawn = await repo.withdrawUnclaimed(id);
                return out;
              };
            }
            const value: unknown = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });

        const { message, job } = await retryJob(
          { ...deps, db },
          { id, caller: null, actor: { type: "user", id: operator } }
        );
        expect(withdrawn).toBe(true);
        expect(await repo.findById(id)).toBeNull();
        expect(message).toContain("Job queued again");
        expect(job).toMatchObject({ id, state: "pending", attemptCount: 0 });
      });
    });

    describe("a retried job's dedupe key", () => {
      it("is the same key it was queued with, and its success closes the work's earlier failures", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const key = `order-${seq}`;
        const { slug, control } = kind();
        // Two failures of the same work: an earlier job, then this one.
        const earlier = await queue(t, slug, { dedupeKey: key });
        await run(t, earlier);
        const id = await queue(t, slug, { dedupeKey: key });
        await run(t, id);
        expect(await stored(t, id)).toMatchObject({
          state: "failed",
          dedupeKey: null,
          releasedDedupeKey: key,
        });
        expect(await openAlertsFor(t, earlier)).toBe(1);

        await t.nextly.jobs.retry({ id, ...as(operator) });
        expect(await stored(t, id)).toMatchObject({
          dedupeKey: key,
          releasedDedupeKey: null,
        });

        control.fail = false;
        await run(t, id);
        // The earlier job's alert is the work's, not this job's: only the
        // key reaches it.
        expect(await openAlertsFor(t, earlier)).toBe(0);
        expect(await openAlertsFor(t, id)).toBe(0);
      });

      it("makes a second copy queued under the key a duplicate while the retried job waits", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const key = `order-${seq}`;
        const { slug } = kind();
        const id = await queue(t, slug, { dedupeKey: key });
        await run(t, id);
        await t.nextly.jobs.retry({ id, ...as(operator) });

        const again = await new JobsRepository(t.adapter).enqueue({
          slug,
          input: null,
          runAt: null,
          runAsUserId: null,
          dedupeKey: key,
          now: new Date(),
        });
        expect(again).toEqual({ id, deduped: true });
      });

      it("lets work done another way withdraw a retried job that waits", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const key = `order-${seq}`;
        const { slug } = kind();
        const id = await queue(t, slug, { dedupeKey: key });
        await run(t, id);
        await t.nextly.jobs.retry({ id, ...as(operator) });

        const repo = new JobsRepository(t.adapter);
        expect(await repo.withdrawUnclaimedByDedupeKeys([key])).toBe(1);
        expect(await repo.findById(id)).toBeNull();
      });
    });

    describe("each refusal's reason", () => {
      /** A sweep's one row, failed for good when `failed` says so. */
      async function sweepRow(t: TestNextly, failed: boolean): Promise<string> {
        const [sweep] = registry().sweeps();
        if (sweep === undefined) throw new Error("no sweep is registered");
        const repo = new JobsRepository(t.adapter);
        const { id } = await repo.enqueue({
          slug: sweep.slug,
          input: null,
          runAt: null,
          runAsUserId: null,
          dedupeKey: sweepDedupeKey(sweep.slug),
          now: new Date(),
        });
        if (failed) {
          const at = new Date();
          await repo.claim(id, "runner", at, 30_000);
          await repo.finalize({
            id,
            runnerId: "runner",
            outcome: "failed",
            nextAttemptAt: null,
            lastError: "down",
            now: at,
          });
        }
        return id;
      }

      /** A job of its own kind, run once: failing, or succeeding. */
      async function ranOnce(
        t: TestNextly,
        opts: { succeed?: boolean; runAs?: string } = {}
      ): Promise<string> {
        const { slug, control } = kind();
        control.fail = opts.succeed !== true;
        const id = await queue(t, slug, { runAs: opts.runAs });
        await run(t, id);
        return id;
      }

      const cases: {
        reason: string;
        action: "retry" | "cancel";
        setup: (t: TestNextly, editor: string) => Promise<string>;
      }[] = [
        { reason: "sweep", action: "retry", setup: t => sweepRow(t, true) },
        { reason: "sweep", action: "cancel", setup: t => sweepRow(t, false) },
        {
          reason: "not-failed",
          action: "retry",
          setup: async t => queue(t, kind().slug),
        },
        {
          reason: "run-as-inactive",
          action: "retry",
          setup: async (t, editor) => {
            const id = await ranOnce(t, { runAs: editor });
            await setActive(t, editor, false);
            return id;
          },
        },
        {
          // A person id that resolves to nobody: the runner fails the job
          // for good at once, as it does once its person is deleted.
          reason: "run-as-missing",
          action: "retry",
          setup: t => ranOnce(t, { runAs: "nobody-by-this-id" }),
        },
        {
          reason: "finished",
          action: "cancel",
          setup: t => ranOnce(t, { succeed: true }),
        },
        {
          // Failed under a key, which a newer job of the same work then took
          // and still holds.
          reason: "superseded",
          action: "retry",
          setup: async t => {
            const key = `work-${seq}`;
            const { slug } = kind();
            const id = await queue(t, slug, { dedupeKey: key });
            await run(t, id);
            await queue(t, slug, { dedupeKey: key });
            return id;
          },
        },
        {
          // A stored state no rule covers, which nothing writes today.
          reason: "not-cancellable",
          action: "cancel",
          setup: async t => {
            const id = await queue(t, kind().slug);
            await t.adapter.update(
              "nextly_jobs",
              { state: "running" },
              { and: [{ column: "id", op: "=", value: id }] }
            );
            return id;
          },
        },
      ];

      for (const { reason, action, setup } of cases) {
        it(`${action} answers ${reason} through REST and the Direct API alike`, async () => {
          const t = await boot(dialect);
          const { operator, editor } = await people(t);
          const id = await setup(t, editor);

          const rest = await post(
            ["jobs", id, action],
            await sessionOf(operator)
          );
          expect(rest.status).toBe(409);
          const error = rest.body.error as
            | { code?: string; data?: unknown }
            | undefined;
          expect(error?.code).toBe("CONFLICT");
          // Only the reason: nothing beyond what the message already says.
          expect(error?.data).toEqual({ reason });

          await expect(
            t.nextly.jobs[action]({ id, ...as(operator) })
          ).rejects.toMatchObject({
            code: "CONFLICT",
            publicData: { reason },
          });
        });
      }
    });

    describe("the record and the two doors", () => {
      it("keeps who acted and when, and the jobs list returns it", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug);
        await run(t, id);
        const before = Date.now();
        await t.nextly.jobs.retry({ id, ...as(operator) });
        await t.nextly.jobs.cancel({ id, ...as(operator) });

        const response = await createDynamicHandlers().GET(
          new Request(`http://localhost/api/jobs?slug=${slug}`, {
            headers: {
              origin: "http://localhost",
              ...(await sessionOf(operator)),
            },
          }),
          { params: Promise.resolve({ params: ["jobs"] }) }
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          items?: Record<string, unknown>[];
        };
        // The canonical list envelope: `items` at the top.
        const [row] = body.items ?? [];
        expect(row).toMatchObject({ id, status: "cancelled", sweep: false });
        const actions = row?.personActions as {
          action: string;
          at: string;
          by: { type: string; id: string; name: string };
        }[];
        expect(actions.map(entry => entry.action)).toEqual(["retry", "cancel"]);
        for (const entry of actions) {
          expect(entry.by).toEqual({
            type: "user",
            id: operator,
            name: operator,
          });
          expect(new Date(entry.at).getTime()).toBeGreaterThanOrEqual(
            before - 1000
          );
        }
      });

      it("answers the same through REST and the Direct API, and refuses a caller without the permission first", async () => {
        const t = await boot(dialect);
        const { operator, editor } = await people(t);
        const { slug } = kind();
        const viaRest = await queue(t, slug);
        const viaDirect = await queue(t, slug);
        await run(t, viaRest);
        await run(t, viaDirect);

        // Refused before anything changes, through either door.
        const refused = await post(
          ["jobs", viaRest, "retry"],
          await sessionOf(editor)
        );
        expect(refused.status).toBe(403);
        await expect(
          t.nextly.jobs.retry({ id: viaDirect, ...as(editor) })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        // A refusal before the read says nothing of whether the job exists.
        expect(
          (
            await post(
              ["jobs", "no-such-job", "cancel"],
              await sessionOf(editor)
            )
          ).status
        ).toBe(403);
        for (const id of [viaRest, viaDirect]) {
          expect(await stored(t, id)).toMatchObject({
            state: "failed",
            personActions: null,
          });
        }

        // Allowed, the two doors answer alike.
        const rest = await post(
          ["jobs", viaRest, "retry"],
          await sessionOf(operator)
        );
        const direct = await t.nextly.jobs.retry({
          id: viaDirect,
          ...as(operator),
        });
        expect(rest.status).toBe(200);
        // The canonical mutation envelope: `item` at the top.
        const restItem = rest.body.item as Record<string, unknown> | undefined;
        expect(rest.body.message).toBe(direct.message);
        // Each door answers with its own job: both are waiting with no
        // attempts, so only the id tells a swapped answer apart.
        for (const [id, item] of [
          [viaRest, restItem],
          [viaDirect, direct.item],
        ] as const) {
          expect(item).toMatchObject({
            id,
            state: "pending",
            status: "waiting",
            attemptCount: 0,
          });
        }

        const restCancel = await post(
          ["jobs", viaRest, "cancel"],
          await sessionOf(operator)
        );
        const directCancel = await t.nextly.jobs.cancel({
          id: viaDirect,
          ...as(operator),
        });
        expect(restCancel.status).toBe(200);
        expect(restCancel.body.message).toBe(directCancel.message);
        // Each door answers with its own job, as it now stands.
        expect(restCancel.body.item).toMatchObject({
          id: viaRest,
          state: "cancelled",
          status: "cancelled",
        });
        expect(directCancel.item).toMatchObject({
          id: viaDirect,
          state: "cancelled",
          status: "cancelled",
        });
        for (const id of [viaRest, viaDirect]) {
          expect((await stored(t, id)).state).toBe("cancelled");
        }
      });
    });
  }
);
