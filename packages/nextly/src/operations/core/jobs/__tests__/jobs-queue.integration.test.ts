/**
 * The job queue's side of `nextly jobs`, through the run path, against a real database, the real
 * jobs runner and the site's one run record:
 *
 * - `jobs retry` queues a failed job again as the same job (same id), which the runner then runs
 *   to done; `--dry-run` changes nothing, and a long run is refused, naming `jobs resume`;
 * - `jobs cancel` ends a waiting job, which no pass then runs, and records who cancelled it;
 * - `jobs list` shows a queued job beside a running long run, each with its kind, never a long
 *   run's own pass as a job, and pages over both with one cursor, skipping and repeating nothing;
 * - a Stuck job (one that keeps trying after its attempts ran out) lists under `--state stuck`
 *   alone, never as queued, and `jobs retry` tries it on the next pass, keeping its attempts;
 * - `jobs list --state running` finds the jobs in flight (a live lease, or stored `running`) in one
 *   read of the database, however many finished jobs are newer, and never one whose lease ran out;
 * - `jobs run` runs one pass of the queue, and its dry run runs nothing;
 * - a person without `manage-background-jobs` neither sees nor steers a queued job.
 *
 * What separates a correct path from a plausible broken one: a retry that inserts a new job (the
 * id changes), a cancel that only answers "cancelled" without the row changing (a pass still runs
 * it), a list that leaves out one source or shows the long run twice (as itself and as its pass),
 * a cursor kept per source that repeats or skips an item, a queue read that ignores who asks, and a
 * running page that reads past every finished job, one small page at a time, to find the few in
 * flight.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../../__tests__/fixtures/permission-holders";
import {
  adapterOf,
  account,
} from "../../../../cli/__tests__/helpers/local-people";
import { CliError } from "../../../../cli/errors/cli-error";
import type { GateAnswer } from "../../../../cli/local-owner/setup-only";
import { container } from "../../../../di/container";
import {
  createDataRunJob,
  DATA_RUN_JOB_SLUG,
  passJobOf,
} from "../../../../domains/data/runs/data-run-job";
import { DataRuns } from "../../../../domains/data/runs/data-runs";
import { NO_HELD_EFFECTS } from "../../../../domains/data/runs/run-held-effects";
import { readPersonActions } from "../../../../domains/jobs/job-person-action-record";
import { defineJob, JobRegistry } from "../../../../domains/jobs/job-registry";
import {
  JobsRepository,
  type JobRow,
} from "../../../../domains/jobs/jobs-repository";
import { runJobNow } from "../../../../domains/jobs/jobs-runner";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  giveRole,
  role,
} from "../../../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
} from "../../../__tests__/local-door-fixtures";
import {
  STUB_EXPORT,
  stubExportOperation,
  stubKinds,
} from "../../../__tests__/long-run-fixtures";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import { assembleOperationList } from "../../../list";
import { passesRunHere } from "../../../long/drive";
import type { OperationRunsDependency } from "../../../long/runs";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../../run/approval";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../../../run/request";
import { JOBS_OPERATIONS } from "..";
import { queuedJobsPage, siteQueue } from "../queue";

const CONFIG = { collections: FIXTURE_COLLECTIONS };

let t: TestNextly | undefined;
let seq = 0;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

function gateOf(id: string, name: string): GateAnswer {
  return {
    kind: "person",
    person: {
      kind: "person",
      userId: id,
      email: `${id}@example.test`,
      name,
      role: "",
      chosen: false,
    },
  };
}

/** The code of the CLI error an outcome ended with. */
function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/** Whole seconds from a fixed start, so every dialect stores each time as given. */
const at = (second: number): Date =>
  new Date(Date.parse("2026-12-14T10:00:00.000Z") + second * 1_000);

/**
 * A site with Olu, who may manage background jobs and holds nothing else, and Ed, an editor who
 * may update the posts (and so follow the stub export's runs) but not manage background jobs. The
 * run record's clock moves only when a test says.
 */
async function install(dialect: TestDialect) {
  t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
  const n = t;
  seq += 1;
  const olu = await userWhoMay(n, `olu-${seq}`, "manage", ["background-jobs"]);
  await account(n, "ed", "Ed", at(0));
  await giveRole(
    n,
    "ed",
    await role(n, "editor", [
      ["read", FIXTURE_POSTS],
      ["update", FIXTURE_POSTS],
    ])
  );
  let now = at(0);
  const clock = () => new Date(now);
  // Each step of a stub run moves the clock on a second, so a pass's time runs out part-way.
  const kinds = stubKinds(() => {
    now = new Date(now.getTime() + 1_000);
  });
  const adapter = adapterOf(n);
  const record = new DataRuns({
    adapter,
    kinds,
    heldEffects: NO_HELD_EFFECTS,
    now: clock,
  });
  const list = await assembleOperationList({
    core: [...JOBS_OPERATIONS, stubExportOperation],
  });
  const runs: OperationRunsDependency = { record, operations: list.operations };
  const passes = new JobRegistry();
  passes.register(
    createDataRunJob({ db: () => adapter, kinds, now: clock, marginMs: 0 })
  );
  const repository = new JobsRepository(adapter);
  return {
    n,
    list,
    runs,
    record,
    repository,
    /** Moves the run record's clock to `second`. */
    setClock: (second: number) => {
      now = at(second);
    },
    /** Runs the pass a long run waits on, here: two steps of the stub. */
    passOf: async (id: string) => {
      const run = await record.get(id);
      const pass = passJobOf(run?.runnerId ?? null);
      if (pass === null) throw new Error(`run ${id} waits on no pass`);
      const runPass = passesRunHere(adapter, passes, {
        now: clock,
        // Two steps of a second each, then it hands on: the run is still running after it.
        maxDurationMs: 2_500,
      });
      await runPass(pass);
    },
    oluId: olu,
    olu: localCaller(adapter, gateOf(olu, "Olu"), CONFIG),
    ed: localCaller(adapter, gateOf("ed", "Ed"), CONFIG),
  };
}

type Site = Awaited<ReturnType<typeof install>>;

/** A run through the local door, as `caller`. */
function run(
  site: Pick<Site, "list" | "runs">,
  operation: string,
  input: unknown,
  caller: RunCaller,
  dryRun = false
): Promise<OperationRunOutcome> {
  return site.list.run(
    { operation, input, door: "local", caller, ...(dryRun ? { dryRun } : {}) },
    {
      activity: NO_ROWS,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
      runs: site.runs,
    }
  );
}

/** The installed registry, which the runner and the queue's rules read. */
function registry(): JobRegistry {
  return container.get<JobRegistry>("jobRegistry");
}

/**
 * A job type of this test's own, which fails while `control.fail` is true. `keepTrying` makes it
 * Stuck when its one attempt fails, rather than failed.
 */
function kind(whenExhausted: "fail" | "keepTrying" = "fail") {
  seq += 1;
  const slug = `test:jobs-queue-${seq}`;
  const control = { fail: true, ran: [] as string[] };
  registry().register(
    defineJob({
      slug,
      handler: (_input, context) => {
        control.ran.push(context.jobId);
        if (control.fail) throw new Error("the provider refused it");
        return Promise.resolve();
      },
      retry: { maxAttempts: 1, whenExhausted },
    })
  );
  return { slug, control };
}

/** Queue one job of `slug`, queued at `second`, due then unless `runAt` says later. */
async function queue(
  site: Site,
  slug: string,
  second: number,
  runAt: Date | null = null
): Promise<string> {
  const { id } = await site.repository.enqueue({
    slug,
    input: { n: 1 },
    runAt,
    runAsUserId: null,
    dedupeKey: null,
    now: at(second),
  });
  return id;
}

async function stored(site: Site, id: string): Promise<JobRow> {
  const row = await site.repository.findById(id);
  if (row === null) throw new Error(`job ${id} is gone`);
  return row;
}

/** A stub export started at `second` as Ed, by its run's ID. */
async function startedRun(site: Site, second: number): Promise<string> {
  site.setClock(second);
  const outcome = await run(site, STUB_EXPORT, { items: 5 }, site.ed);
  expect(outcome).toMatchObject({ status: "started" });
  const id = outcome.job?.id;
  if (id === undefined) throw new Error("no run started");
  return id;
}

describe.each(getConfiguredTestDialects())("jobs: the queue (%s)", dialect => {
  it("retries a failing job as the same job, which then runs to done; a dry run changes nothing", async () => {
    const site = await install(dialect);
    const { slug, control } = kind();
    const id = await queue(site, slug, 1);
    await runJobNow(adapterOf(site.n), registry(), id);
    expect(await stored(site, id)).toMatchObject({ state: "failed" });

    const planned = await run(site, "jobs.retry", { id }, site.olu, true);
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    expect(planned.plan?.steps.join(" ")).toContain(`Queue job ${id}`);
    expect(await stored(site, id)).toMatchObject({ state: "failed" });

    const retried = await run(site, "jobs.retry", { id }, site.olu);
    expect(retried).toMatchObject({
      status: "done",
      exitCode: 0,
      result: { kind: "job", id, task: slug, state: "queued", attempts: 0 },
    });
    // The same row, queued again, with Olu recorded as having retried it.
    const row = await stored(site, id);
    expect(row).toMatchObject({ state: "pending", attemptCount: 0 });
    expect(readPersonActions(row.personActions)).toMatchObject([
      { action: "retry", by: { type: "user", id: site.oluId } },
    ]);

    control.fail = false;
    await runJobNow(adapterOf(site.n), registry(), id);
    expect(await stored(site, id)).toMatchObject({ state: "done" });
    // It ran as the same job both times: no second row was made for the retry.
    expect(control.ran).toEqual([id, id]);
  });

  it("refuses to retry a long run, naming jobs resume", async () => {
    const site = await install(dialect);
    const runId = await startedRun(site, 1);
    const outcome = await run(site, "jobs.retry", { id: runId }, site.olu);
    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.error).toBeInstanceOf(NextlyError);
    expect((outcome.error as NextlyError).publicMessage).toContain(
      `nextly jobs resume ${runId}`
    );
    expect(await site.record.get(runId)).toMatchObject({ state: "queued" });
  });

  it("cancels a waiting job, which no pass then runs, and records who cancelled it", async () => {
    const site = await install(dialect);
    const { slug, control } = kind();
    control.fail = false;
    const id = await queue(site, slug, 1);

    const cancelled = await run(site, "jobs.cancel", { id }, site.olu);
    expect(cancelled).toMatchObject({
      status: "done",
      result: { kind: "job", id, state: "cancelled", status: "cancelled" },
    });
    const row = await stored(site, id);
    expect(row.state).toBe("cancelled");
    expect(readPersonActions(row.personActions)).toMatchObject([
      { action: "cancel", by: { type: "user", id: site.oluId } },
    ]);

    await runJobNow(adapterOf(site.n), registry(), id);
    expect(control.ran).toEqual([]);
    expect((await stored(site, id)).state).toBe("cancelled");
  });

  it("lists a queued job beside a running long run, each with its kind, and never the run's pass as a job", async () => {
    const site = await install(dialect);
    const { slug } = kind();
    const runId = await startedRun(site, 1);
    await site.passOf(runId);
    expect(await site.record.get(runId)).toMatchObject({ state: "running" });
    // The long run's pass is a row of the queue too.
    const passes = await site.repository.listRecent({
      limit: 10,
      slug: DATA_RUN_JOB_SLUG,
    });
    expect(passes.length).toBeGreaterThan(0);
    const jobId = await queue(site, slug, 2);

    const listed = await run(site, "jobs.list", {}, site.olu);
    expect(listed).toMatchObject({ status: "done" });
    const items = (listed.result as { items: Record<string, unknown>[] }).items;
    expect(items).toEqual([
      expect.objectContaining({
        kind: "job",
        id: jobId,
        task: slug,
        state: "queued",
      }),
      expect.objectContaining({
        kind: "run",
        id: runId,
        operation: STUB_EXPORT,
        state: "running",
      }),
    ]);

    // Ed may follow the export's runs, but not manage background jobs: the run, and no job.
    const edList = await run(site, "jobs.list", {}, site.ed);
    expect(
      (edList.result as { items: Record<string, unknown>[] }).items.map(
        item => item.id
      )
    ).toEqual([runId]);
    // And a queued job reads to Ed as one that does not exist, changing nothing.
    const edCancel = await run(site, "jobs.cancel", { id: jobId }, site.ed);
    expect(edCancel).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(edCancel)).toBe("BACKGROUND_RUN_NOT_FOUND");
    expect((await stored(site, jobId)).state).toBe("pending");
  });

  it("pages over runs and queued jobs with one cursor, newest first, repeating and skipping none", async () => {
    const site = await install(dialect);
    const { slug } = kind();
    const run1 = await startedRun(site, 1);
    const job2 = await queue(site, slug, 2);
    const run3 = await startedRun(site, 3);
    const job4 = await queue(site, slug, 4);

    const seen: unknown[] = [];
    let after: string | undefined;
    for (let page = 0; page < 6; page += 1) {
      const outcome = await run(
        site,
        "jobs.list",
        { limit: 1, ...(after === undefined ? {} : { after }) },
        site.olu
      );
      const result = outcome.result as {
        items: { id: string; kind: string }[];
        meta: { next: string | null };
      };
      seen.push(...result.items.map(item => `${item.kind}:${item.id}`));
      if (result.meta.next === null) break;
      after = result.meta.next;
    }
    expect(seen).toEqual([
      `job:${job4}`,
      `run:${run3}`,
      `job:${job2}`,
      `run:${run1}`,
    ]);

    // Filtered to one kind and one state, the same order holds.
    const queuedOnly = await run(
      site,
      "jobs.list",
      { kind: "job", state: "queued" },
      site.olu
    );
    expect(
      (queuedOnly.result as { items: { id: string }[] }).items.map(
        item => item.id
      )
    ).toEqual([job4, job2]);
  });

  it("lists a Stuck job under stuck alone, and retry tries it on the next pass, keeping its attempts", async () => {
    const site = await install(dialect);
    const stuckKind = kind("keepTrying");
    const waitingKind = kind();
    const stuckId = await queue(site, stuckKind.slug, 1);
    await runJobNow(adapterOf(site.n), registry(), stuckId);
    const stuckRow = await stored(site, stuckId);
    // Stored `pending`, as a waiting job is: only the Stuck mark tells them apart.
    expect(stuckRow).toMatchObject({ state: "pending", attemptCount: 1 });
    expect(stuckRow.stuckSince).not.toBeNull();
    const waitingId = await queue(site, waitingKind.slug, 2);

    const ids = async (state: string) => {
      const outcome = await run(
        site,
        "jobs.list",
        { kind: "job", state },
        site.olu
      );
      expect(outcome).toMatchObject({ status: "done" });
      return (
        outcome.result as { items: { id: string; state: string }[] }
      ).items.map(item => `${item.state}:${item.id}`);
    };
    expect(await ids("stuck")).toEqual([`stuck:${stuckId}`]);
    expect(await ids("queued")).toEqual([`queued:${waitingId}`]);
    // The page read narrows by the mark in the query, not only after it.
    const narrowed = await site.repository.listPage({
      limit: 10,
      states: ["pending"],
      stuck: "only",
    });
    expect(narrowed.map(row => row.id)).toEqual([stuckId]);

    const planned = await run(
      site,
      "jobs.retry",
      { id: stuckId },
      site.olu,
      true
    );
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    expect(planned.plan?.steps.join(" ")).toContain(`Try stuck job ${stuckId}`);

    const retried = await run(site, "jobs.retry", { id: stuckId }, site.olu);
    expect(retried).toMatchObject({
      status: "done",
      exitCode: 0,
      result: { kind: "job", id: stuckId, state: "stuck", attempts: 1 },
    });
    // Due now, with its attempts and its mark kept: not requeued with a fresh set.
    const due = await stored(site, stuckId);
    expect(due).toMatchObject({ state: "pending", attemptCount: 1 });
    expect(due.stuckSince).not.toBeNull();
    expect(due.nextAttemptAt?.getTime() ?? 0).toBeLessThanOrEqual(Date.now());

    stuckKind.control.fail = false;
    await runJobNow(adapterOf(site.n), registry(), stuckId);
    expect(await stored(site, stuckId)).toMatchObject({ state: "done" });
    expect(stuckKind.control.ran).toEqual([stuckId, stuckId]);
  });

  it("lists running jobs in one read, however many finished jobs are newer, and none whose lease ran out", async () => {
    const site = await install(dialect);
    const { slug } = kind();
    const set = (id: string, data: Record<string, unknown>) =>
      adapterOf(site.n).update("nextly_jobs", data, {
        and: [{ column: "id", op: "=", value: id }],
      });
    const tenMinutes = 10 * 60 * 1_000;
    // A live lease on a job still stored `pending`, as a runner's claim leaves it.
    const inFlight = await queue(site, slug, 1);
    await set(inFlight, {
      lockedBy: "runner-a",
      lockedUntil: new Date(Date.now() + tenMinutes),
    });
    // A lease that ran out: the job waits to be claimed again, and is not running.
    const lapsed = await queue(site, slug, 2);
    await set(lapsed, {
      lockedBy: "runner-b",
      lockedUntil: new Date(Date.now() - tenMinutes),
    });
    const storedRunning = await queue(site, slug, 3);
    await set(storedRunning, { state: "running" });
    // Twelve finished jobs, all queued after those three, so the list's order reaches them first.
    for (let second = 10; second < 22; second += 1) {
      await set(await queue(site, slug, second), { state: "done" });
    }

    const reads = vi.spyOn(site.repository, "listPage");
    const ofSite = { ...siteQueue(), repository: site.repository };
    const first = await queuedJobsPage(ofSite, { limit: 1, state: "running" });
    expect(first.map(listed => listed.job.id)).toEqual([storedRunning]);
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockClear();
    const every = await queuedJobsPage(ofSite, {
      limit: 10,
      state: "running",
    });
    expect(
      every.map(listed => `${listed.job.status}:${listed.job.id}`)
    ).toEqual([`running:${storedRunning}`, `running:${inFlight}`]);
    expect(reads).toHaveBeenCalledTimes(1);

    // The command lists the same two.
    const outcome = await run(
      site,
      "jobs.list",
      { kind: "job", state: "running" },
      site.olu
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(
      (outcome.result as { items: { id: string }[] }).items.map(item => item.id)
    ).toEqual([storedRunning, inFlight]);
  });

  it("runs one pass of the queue; its dry run runs nothing", async () => {
    const site = await install(dialect);
    const { slug, control } = kind();
    control.fail = false;
    const id = await queue(site, slug, 1);

    const planned = await run(site, "jobs.run", {}, site.olu, true);
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    expect(control.ran).toEqual([]);
    expect((await stored(site, id)).state).toBe("pending");

    const ran = await run(site, "jobs.run", {}, site.olu);
    expect(ran).toMatchObject({ status: "done", exitCode: 0 });
    expect(control.ran).toEqual([id]);
    expect((await stored(site, id)).state).toBe("done");
    expect((ran.result as { done: number }).done).toBeGreaterThanOrEqual(1);

    // Ed may not run the queue: refused before anything runs.
    const other = await queue(site, slug, 2);
    const refused = await run(site, "jobs.run", {}, site.ed);
    expect(refused).toMatchObject({ status: "refused", exitCode: 2 });
    expect((await stored(site, other)).state).toBe("pending");
  });
});
