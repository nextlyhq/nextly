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

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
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
import { JOB_FAILED_NOTICE } from "../job-failed-notice";
import { JobRegistry, defineJob } from "../job-registry";
import { JobsRepository, type JobRow } from "../jobs-repository";
import { runJobNow, sweepDedupeKey } from "../jobs-runner";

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
  } = { fail: true, ran: [] };
  registry().register(
    defineJob({
      slug,
      handler: async (_input, context) => {
        control.ran.push(context.jobId);
        control.started?.();
        if (control.gate) await control.gate;
        if (control.fail) throw new Error("the provider refused it");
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

/** The person who may manage background jobs, and one who may not. */
async function people(t: TestNextly) {
  seq += 1;
  const operator = await userWhoMay(t, `operator-${seq}`, "manage", [
    "background-jobs",
  ]);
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
  const rows = await t.adapter.select<{ resolvedAt: unknown }>(NOTICES_TABLE, {
    columns: ["resolvedAt"],
    where: {
      and: [
        { column: "kind", op: "=", value: JOB_FAILED_NOTICE.key },
        { column: "occurrence", op: "=", value: jobId },
      ],
    },
  });
  return rows.filter(row => row.resolvedAt === null).length;
}

/** Every failure alert item about this job, open or fixed. */
async function alertsFor(t: TestNextly, jobId: string): Promise<number> {
  const rows = await t.adapter.select<{ id: unknown }>(NOTICES_TABLE, {
    columns: ["id"],
    where: {
      and: [
        { column: "kind", op: "=", value: JOB_FAILED_NOTICE.key },
        { column: "occurrence", op: "=", value: jobId },
      ],
    },
  });
  return rows.length;
}

/** A read of the person's Inbox, which settles open alerts as every read does. */
function readInbox(userId: string) {
  return container.get<NoticesService>("noticesService").find({ userId });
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
        expect(again.message).toBe("This job is already queued again.");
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

        const { item } = await t.nextly.jobs.cancel({ id, ...as(operator) });
        expect(item).toMatchObject({ state: "cancelled", status: "cancelled" });

        // Due now, so only the state keeps it from running.
        const repo = new JobsRepository(t.adapter);
        expect(await repo.findDue({ now: new Date(), limit: 10 })).toEqual([]);
        expect(await run(t, id)).toMatchObject({ claimed: 0 });
        expect(control.ran).toEqual([]);
        expect((await stored(t, id)).state).toBe("cancelled");
      });

      it("races a runner's claim at the same moment, and exactly one wins", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const repo = new JobsRepository(t.adapter);
        for (let round = 0; round < 8; round += 1) {
          const id = await queue(t, slug);
          const [claimed] = await Promise.all([
            repo.claim(id, `runner-${round}`, new Date(), 30_000),
            t.nextly.jobs.cancel({ id, ...as(operator) }),
          ]);
          const job = await stored(t, id);
          // Either the claim won, and the cancel became a request for the
          // running attempt, or the cancel won and nothing was claimed.
          if (claimed !== null) {
            expect(job.state).toBe("pending");
            expect(job.cancelRequestedAt).not.toBeNull();
          } else {
            expect(job.state).toBe("cancelled");
          }
        }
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

      it("stays one open item when a retried job fails for good again", async () => {
        const t = await boot(dialect);
        const { operator } = await people(t);
        const { slug } = kind();
        const id = await queue(t, slug, { dedupeKey: `order-${seq}` });
        await run(t, id);
        await t.nextly.jobs.retry({ id, ...as(operator) });
        await run(t, id);
        expect((await stored(t, id)).state).toBe("failed");
        // One person (the operator; there is no super admin here), one item.
        expect(await alertsFor(t, id)).toBe(1);
        expect(await openAlertsFor(t, id)).toBe(1);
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
          data?: { items: Record<string, unknown>[] };
        };
        const [row] = body.items ?? body.data?.items ?? [];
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
        const restItem = (rest.body.item ??
          (rest.body.data as Record<string, unknown> | undefined)?.item) as
          | Record<string, unknown>
          | undefined;
        expect(rest.body.message).toBe(direct.message);
        for (const item of [restItem, direct.item]) {
          expect(item).toMatchObject({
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
        for (const id of [viaRest, viaDirect]) {
          expect((await stored(t, id)).state).toBe("cancelled");
        }
      });
    });
  }
);
