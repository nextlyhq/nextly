/**
 * Long data runs against a REAL database, on every dialect the integration
 * run configures (CI covers SQLite, PostgreSQL and MySQL).
 *
 * Each case runs the fixture kind (`helpers/fixture-run-kind.ts`), which
 * copies a made-up site: entries into a collection's table, written with the
 * step's position, and media files into a folder, written outside the
 * database and named by their number. What a case checks is the run's
 * record and the copy it left: every entry once, and every file's bytes as
 * its seed says.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  account,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import {
  continueDataRunLocally,
  runDataRunLocally,
} from "../../../../cli/data-run-local";
import { defineCollection, text } from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { DATA_RUNS_TABLE } from "../../../../schemas/data-runs/table-name";
import { consoleLogger } from "../../../../shared/types";
import { SCHEDULED_WORK_DOCS } from "../../../health/scheduled-work-health";
import {
  NEW_SITE_GRACE_MS,
  SCHEDULED_WORK_LATE_AFTER_MS,
} from "../../../health/scheduled-work-state";
import { recordSiteFirstStarted } from "../../../health/scheduled-work-times";
import type { JobContentApi } from "../../../jobs/job-content-api";
import { withPersonAction } from "../../../jobs/job-person-action-record";
import { JobRegistry, type JobContext } from "../../../jobs/job-registry";
import { JobsRepository } from "../../../jobs/jobs-repository";
import { runJobsPass } from "../../../jobs/jobs-runner";
import { JOBS_TABLE } from "../../../jobs/jobs-table";
import { MetaService } from "../../../meta/services/meta-service";
import {
  createDataRunJob,
  DATA_RUN_JOB_SLUG,
  passJobOf,
  passRunner,
  UNKNOWN_KIND_RETRY_MS,
} from "../data-run-job";
import { DataRuns, type DataRunView } from "../data-runs";
import { liveRunAsReads, runAsResolver } from "../run-as";
import { RUN_HOLD_MS } from "../run-hold";
import { NO_HELD_EFFECTS, type RunHeldEffects } from "../run-held-effects";
import {
  defineRunKind,
  RunKindRegistry,
  type RunJson,
  type RunStepContext,
  type RunStepOutcome,
} from "../run-kinds";
import { runSteps, type RunRunner } from "../run-steps";
import { RunsRepository, type DataRunRow } from "../runs-repository";

import {
  entryId,
  expectedFileHash,
  FIXTURE_KIND,
  fileHash,
  filePath,
  fixtureRunKind,
  type FixtureInput,
  type FixturePosition,
} from "./helpers/fixture-run-kind";

const COLLECTIONS = ["copied", "baseline"] as const;

/** Entries in the kill test's run: 300 steps of 40. */
const KILL_TEST_ENTRIES = 12_000;

let current: TestNextly | undefined;
const folders: string[] = [];
// Every runner process still alive, killed on the way out whatever happens,
// a timed-out case included, so none is left holding the database or the run.
const live = new Set<ChildProcess>();

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const proc of live) proc.kill("SIGKILL");
  live.clear();
  await current?.destroy();
  current = undefined;
  await Promise.all(
    folders.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nextly-data-runs-"));
  folders.push(dir);
  return dir;
}

async function boot(
  dialect: TestDialect,
  options: { sqliteFile?: string } = {}
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    ...(options.sqliteFile === undefined
      ? {}
      : {
          adapter: await createAdapter({
            type: "sqlite",
            url: `file:${options.sqliteFile}`,
          }),
        }),
    collections: COLLECTIONS.map(slug =>
      defineCollection({ slug, fields: [text({ name: "title" })] })
    ),
  });
  return current;
}

type StepHook = (
  context: RunStepContext<FixtureInput, FixturePosition>
) => void | Promise<void>;

function kindsWith(onStep?: StepHook): RunKindRegistry {
  const kinds = new RunKindRegistry();
  kinds.register(fixtureRunKind(onStep));
  return kinds;
}

function runsOn(
  app: TestNextly,
  kinds: RunKindRegistry,
  options: {
    now?: () => Date;
    heldEffects?: RunHeldEffects;
    adapter?: TestNextly["adapter"];
  } = {}
): DataRuns {
  return new DataRuns({
    adapter: options.adapter ?? app.adapter,
    kinds,
    heldEffects: options.heldEffects ?? NO_HELD_EFFECTS,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

/** The step loop's own dependencies, on the suite's database. */
function stepDeps(
  app: TestNextly,
  kinds: RunKindRegistry,
  options: { now?: () => Date; heldEffects?: RunHeldEffects } = {}
) {
  return {
    store: new RunsRepository(app.adapter),
    kinds,
    heldEffects: options.heldEffects ?? NO_HELD_EFFECTS,
    runAs: runAsResolver(liveRunAsReads(app.adapter)),
    ...(options.now === undefined ? {} : { now: options.now }),
  };
}

/** A runner that takes a run over from no one, as a CLI process is. */
function plainRunner(id: string): RunRunner {
  return { id, mayTakeOver: () => false };
}

/**
 * The suite's adapter, with `select` on the runs table and `updateCount`
 * calls passed through `hooks` first: what another process does between a
 * caller's read and its write.
 */
function adapterWith(
  app: TestNextly,
  hooks: {
    afterRunsRead?: (rows: DataRunRow[]) => Promise<void>;
    beforeUpdate?: (data: Record<string, unknown>) => Promise<void>;
  }
): TestNextly["adapter"] {
  const target = app.adapter;
  return new Proxy(target, {
    get(_, property) {
      if (property === "select") {
        return async (
          table: string,
          options?: Parameters<typeof target.select>[1]
        ) => {
          const rows = await target.select<DataRunRow>(table, options);
          if (table === DATA_RUNS_TABLE) await hooks.afterRunsRead?.(rows);
          return rows;
        };
      }
      if (property === "updateCount") {
        return async (
          table: string,
          data: Record<string, unknown>,
          where: Parameters<typeof target.updateCount>[2]
        ) => {
          await hooks.beforeUpdate?.(data);
          return target.updateCount(table, data, where);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function input(
  dir: string,
  overrides: Partial<FixtureInput> = {}
): FixtureInput {
  return {
    table: "dc_copied",
    dir,
    entries: 30,
    files: 3,
    fileBytes: 64 * 1024,
    entriesPerStep: 10,
    filesPerStep: 1,
    seed: "fixture",
    ...overrides,
  };
}

/** The entries a table holds, by id. */
async function entriesIn(app: TestNextly, table: string): Promise<string[]> {
  const rows = await app.adapter.select<{ id: string; title: string }>(table, {
    columns: ["id", "title"],
  });
  return rows.map(row => `${row.id}=${row.title}`).sort();
}

/** The entries a fixture run of `count` should leave, by id. */
function expectedEntries(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `${entryId(n)}=Entry ${n}`);
}

/** Each file in a folder, with its hash, by name. */
async function filesIn(dir: string): Promise<Record<string, string>> {
  const names = (await readdir(dir)).sort();
  const hashes: Record<string, string> = {};
  for (const name of names) hashes[name] = await fileHash(join(dir, name));
  return hashes;
}

/** The files a fixture run should leave, with their hashes, by name. */
function expectedFiles(fixture: FixtureInput): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (let file = 0; file < fixture.files; file += 1) {
    hashes[filePath("", file).replace(/^[\\/]/, "")] = expectedFileHash(
      fixture.seed,
      file,
      fixture.fileBytes
    );
  }
  return hashes;
}

/** Each jobs pass until the run is done, at most `max`: when it ran, and the steps it took. */
async function passesUntilDone(
  app: TestNextly,
  registry: JobRegistry,
  runId: string,
  clock: ReturnType<typeof testClock>,
  max: number
): Promise<Array<{ startedAt: number; endedAt: number; steps: number }>> {
  const repo = new RunsRepository(app.adapter);
  const passes: Array<{ startedAt: number; endedAt: number; steps: number }> =
    [];
  let before = (await repo.get(runId))!;
  while (before.state !== "done" && passes.length < max) {
    const startedAt = clock.now().getTime();
    await runJobsPass(app.adapter, registry, {
      now: clock.now,
      maxDurationMs: 25_000,
      retentionMs: null,
    });
    const after = (await repo.get(runId))!;
    passes.push({
      startedAt,
      endedAt: clock.now().getTime(),
      steps: after.step - before.step,
    });
    before = after;
  }
  return passes;
}

/** A clock that moves only when told. */
function testClock(start: string) {
  let at = Date.parse(start);
  return {
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
  };
}

/**
 * Record `attempt` as the job's current attempt, as the jobs runner writes it
 * on the job's row before it starts that attempt's handler.
 */
async function recordAttempt(
  app: TestNextly,
  jobId: string,
  attempt: number,
  /** When a person's Retry restarted the job's count, as the job keeps it. */
  retriedAt?: Date
): Promise<void> {
  await app.adapter.updateCount(
    JOBS_TABLE,
    {
      attempt_count: attempt,
      ...(retriedAt === undefined
        ? {}
        : { person_actions: withPersonAction(null, "retry", null, retriedAt) }),
    },
    { and: [{ column: "id", op: "=", value: jobId }] }
  );
}

/** One attempt at a pass's job, through the job's own handler. */
async function runPassAttempt(
  app: TestNextly,
  kinds: RunKindRegistry,
  pass: { jobId: string; attempt: number; runId: string },
  now: () => Date = () => new Date(),
  adapter: TestNextly["adapter"] = app.adapter
): Promise<void> {
  const job = createDataRunJob({ db: () => adapter, kinds, now });
  const at = now();
  const context: JobContext = {
    jobId: pass.jobId,
    attempt: pass.attempt,
    user: null,
    now: at,
    // A pass reads and writes no content through it.
    content: {} as JobContentApi,
    deadline: new Date(at.getTime() + 25_000),
  };
  await job.handler({ runId: pass.runId }, context);
}

/** A jobs registry holding only the data run job, on `kinds`. */
function registryOf(
  app: TestNextly,
  kinds: RunKindRegistry,
  options: { now?: () => Date; marginMs?: number } = {}
): JobRegistry {
  const registry = new JobRegistry();
  registry.register(
    createDataRunJob({ db: () => app.adapter, kinds, ...options })
  );
  return registry;
}

const WAITING_KIND = "test:waits";
const HOUR_MS = 60 * 60 * 1000;

/** A kind whose every step puts its run off for an hour, counted in `taken`. */
function waitingKinds(taken: number[]): RunKindRegistry {
  const kinds = new RunKindRegistry();
  kinds.register(
    defineRunKind({
      kind: WAITING_KIND,
      start: async () => ({ position: {}, stage: "waiting", counts: {} }),
      step: async (context): Promise<RunStepOutcome<RunJson>> => {
        taken.push(context.step);
        return {
          position: {},
          stage: "waiting",
          counts: {},
          retryAt: new Date(context.now.getTime() + HOUR_MS),
        };
      },
    })
  );
  return kinds;
}

/** The data run job's pending passes for a run. */
async function pendingPasses(app: TestNextly, runId: string) {
  const due = await new JobsRepository(app.adapter).findDue({
    now: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    limit: 100,
    slug: DATA_RUN_JOB_SLUG,
  });
  return due.filter(job => (job.input as { runId?: string }).runId === runId);
}

/**
 * The run once its pass under way has ended and handed it to the next one (its holder is a bare
 * job id again): what a stopped wait leaves behind once the pass in flight settles.
 */
async function handedOn(runs: DataRuns, runId: string): Promise<DataRunView> {
  for (let tries = 0; tries < 500; tries += 1) {
    const run = await runs.get(runId);
    if (
      run !== null &&
      run.runnerId !== null &&
      !run.runnerId.includes("#") &&
      run.step > 0
    ) {
      return run;
    }
    await sleep(10);
  }
  throw new Error(`run ${runId} was never handed on`);
}

/** The kill test's run: 300 short steps, so it outlasts several kills. */
function killTestInput(dir: string, table: string): FixtureInput {
  return input(dir, {
    table,
    entries: KILL_TEST_ENTRIES,
    files: 300,
    fileBytes: 64 * 1024,
    entriesPerStep: 40,
    filesPerStep: 1,
    seed: "kill-test",
  });
}

/** A jobs runner in a child process, as the kill test starts it. */
interface RunnerProcess {
  proc: ChildProcess;
  exited: Promise<number | null>;
  /**
   * Whether it got to work, having entered its first step: false when it
   * exited first, or took a minute to.
   */
  ready: Promise<boolean>;
}

/**
 * Start `helpers/data-run-process.ts` with `args`, adding what it prints to
 * a new entry of `log`.
 */
function startRunner(args: string[], log: string[]): RunnerProcess {
  const child = join(__dirname, "helpers", "data-run-process.ts");
  const proc = spawn(process.execPath, ["--import", "tsx", child, ...args], {
    cwd: join(__dirname, "..", "..", "..", "..", ".."),
    stdio: "pipe",
  });
  live.add(proc);
  const round = log.length;
  log.push("");
  const exited = new Promise<number | null>(resolve =>
    proc.on("exit", code => {
      live.delete(proc);
      resolve(code);
    })
  );
  const ready = new Promise<boolean>(resolve => {
    const bound = setTimeout(() => resolve(false), 60_000);
    proc.stdout.on("data", chunk => {
      log[round] += String(chunk);
      if (log[round]!.includes("stepping\n")) {
        clearTimeout(bound);
        resolve(true);
      }
    });
    void exited.then(() => {
      clearTimeout(bound);
      resolve(false);
    });
  });
  proc.stderr.on("data", chunk => {
    log[round] += String(chunk);
  });
  return { proc, exited, ready };
}

/**
 * Start a runner process and kill it at a seeded random moment, up to ten
 * times, while the run goes on. The step the run had saved at each kill that
 * landed mid-run.
 */
async function killAtRandomPoints(
  start: () => RunnerProcess,
  runs: DataRuns,
  runId: string
): Promise<number[]> {
  // Kill points from a fixed seed, so a failure can be run again.
  let state = 0x2611;
  const random = () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
  const killedAt: number[] = [];
  for (let round = 0; round < 10; round += 1) {
    const { proc, exited, ready } = start();
    if (!(await ready)) {
      proc.kill("SIGKILL");
      await exited;
      return killedAt;
    }
    // Timed from the process's first step, not from its start or from a
    // pass that found nothing due yet.
    const delay = 300 + Math.floor(random() * 1_500);
    const outcome = await Promise.race([
      exited.then(() => "exited" as const),
      sleep(delay).then(() => "kill" as const),
    ]);
    if (outcome === "exited") return killedAt;
    proc.kill("SIGKILL");
    await exited;
    const at = (await runs.get(runId))!;
    if (at.state === "done") return killedAt;
    killedAt.push(at.step);
  }
  return killedAt;
}

describe.each(getConfiguredTestDialects())("data runs (%s)", dialect => {
  it("shows a run's record while it runs: state, stage, counts and step", async () => {
    const app = await boot(dialect);
    await account(app, "user-1", "Ada", minute(1));
    const dir = await folder();
    const seen: DataRunView[] = [];
    let runs: DataRuns | undefined;
    // Each step takes nearly a whole hold, so a hold not renewed as steps
    // are saved would have lapsed by the third.
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(async context => {
      clock.advance(RUN_HOLD_MS - 1_000);
      // Read through the record, as the run page and `nextly jobs get` do,
      // in the middle of the third step.
      if (context.step === 2) {
        const run = await runs!.get(context.runId);
        if (run !== null) seen.push(run);
      }
    });
    runs = runsOn(app, kinds, { now: clock.now });

    const started = await runs.start({
      kind: FIXTURE_KIND,
      input: input(dir),
      startedBy: "user-1",
      startedWith: { kind: "local-owner" },
      onBehalfOf: "user-2",
      siteRole: "production",
      planDigest: "digest-1",
    });
    expect(started).toMatchObject({
      kind: FIXTURE_KIND,
      state: "queued",
      stage: "copying",
      counts: { entries: { done: 0, total: 30 }, media: { done: 0, total: 3 } },
      step: 0,
      runsIn: "jobs",
      startedBy: "user-1",
      onBehalfOf: "user-2",
      siteRole: "production",
      planDigest: "digest-1",
      startedAt: null,
      endedAt: null,
    });

    // Taken as its first pass takes it: the run is handed to that pass.
    const [pass] = await pendingPasses(app, started.id);
    expect(started.runnerId).toBe(pass!.id);
    await runSteps(stepDeps(app, kinds, { now: clock.now }), {
      runId: started.id,
      runner: passRunner(pass!.id, { generation: 0, attempt: 1 }),
      deadline: null,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      state: "running",
      runnerId: passRunner(pass!.id, { generation: 0, attempt: 1 }).id,
      runnerStopped: false,
      stage: "copying",
      step: 2,
      position: { entry: 20, file: 2 },
      counts: {
        entries: { done: 20, total: 30 },
        media: { done: 2, total: 3 },
      },
      endedAt: null,
    });
    expect(seen[0]!.startedAt).toBeInstanceOf(Date);

    const ended = await runs.get(started.id);
    expect(ended).toMatchObject({
      state: "done",
      stage: "done",
      step: 3,
      result: { entries: 30, files: 3 },
    });
    expect(ended!.endedAt).toBeInstanceOf(Date);
  });

  it("finishes a run of 20,000 entries and 1 GB of media across passes of 25 seconds", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    // Each step costs 3 s on the test clock, so a 25-second pass holds
    // seven steps (the last starting at 18 s; at 21 s, 2 s is left before
    // the 2 s margin, less than a step).
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(() => clock.advance(3_000));
    const runs = runsOn(app, kinds, { now: clock.now });
    const registry = new JobRegistry();
    registry.register(
      createDataRunJob({
        db: () => app.adapter,
        kinds,
        now: clock.now,
        marginMs: 2_000,
      })
    );

    const fixture = input(dir, {
      entries: 20_000,
      files: 128,
      fileBytes: 8 * 1024 * 1024,
      entriesPerStep: 625,
      filesPerStep: 4,
      seed: "a-gigabyte",
    });
    const run = await runs.start({ kind: FIXTURE_KIND, input: fixture });

    const passes = await passesUntilDone(app, registry, run.id, clock, 20);

    // 32 steps (20,000 / 625 entries, 128 / 4 files), seven to a pass.
    expect(passes.map(pass => pass.steps)).toEqual([7, 7, 7, 7, 4]);
    for (const pass of passes) {
      expect(pass.endedAt - pass.startedAt).toBeLessThanOrEqual(25_000);
    }

    const ended = await runs.get(run.id);
    expect(ended).toMatchObject({
      state: "done",
      step: 32,
      counts: {
        entries: { done: 20_000, total: 20_000 },
        media: { done: 128, total: 128 },
      },
    });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(20_000).sort()
    );
    expect(await filesIn(dir)).toEqual(expectedFiles(fixture));
    let total = 0;
    for (const name of await readdir(dir)) {
      total += (await stat(join(dir, name))).size;
    }
    expect(total).toBe(1024 * 1024 * 1024);
    expect(await pendingPasses(app, run.id)).toEqual([]);
  }, 900_000);

  it("resumes after its process is killed at random points, ending as a run never interrupted", async () => {
    const sqliteDir = dialect === "sqlite" ? await folder() : undefined;
    const sqliteFile =
      sqliteDir === undefined ? undefined : join(sqliteDir, "site.db");
    const app = await boot(dialect, { sqliteFile });
    const url =
      sqliteFile === undefined
        ? process.env.DATABASE_URL
        : `file:${sqliteFile}`;
    expect(url).toBeTruthy();

    const kinds = kindsWith();
    const runs = runsOn(app, kinds);

    // The run the process works on, killed again and again.
    const killedDir = await folder();
    const killed = await runs.start({
      kind: FIXTURE_KIND,
      input: killTestInput(killedDir, "dc_copied"),
    });

    // Everything each process printed, to show why a run did not finish.
    const log: string[] = [];
    // Each step takes 25 ms in the process, so its 300 steps outlast the
    // kills on any machine, however fast its database.
    const start = () =>
      startRunner([dialect, url!, killed.id, "800", "25"], log);
    let code: number | null;
    let killedAt: number[];
    try {
      killedAt = await killAtRandomPoints(start, runs, killed.id);
      // Then one more, left to finish, within a bound.
      const last = start();
      const bound = setTimeout(() => last.proc.kill("SIGKILL"), 180_000);
      code = await last.exited;
      clearTimeout(bound);
    } finally {
      for (const proc of live) proc.kill("SIGKILL");
    }
    expect(code, log.join("\n---\n")).toBe(0);
    expect(log.at(-1)!.trim().split("\n").at(-1)).toBe("done");
    // The control: the process was killed mid-run, at work, at five or
    // more different points of the run, not before it had started.
    expect(new Set(killedAt).size, log.join("\n---\n")).toBeGreaterThanOrEqual(
      5
    );
    expect(Math.min(...killedAt)).toBeGreaterThan(0);

    // The same run, never interrupted, into the other table and folder.
    const baselineDir = await folder();
    const baseline = await runs.start({
      kind: FIXTURE_KIND,
      input: killTestInput(baselineDir, "dc_baseline"),
      runsIn: "local",
    });
    await runSteps(stepDeps(app, kinds), {
      runId: baseline.id,
      runner: plainRunner("baseline-runner"),
      deadline: null,
    });

    const killedRun = await runs.get(killed.id);
    const baselineRun = await runs.get(baseline.id);
    expect(killedRun).toMatchObject({ state: "done", error: null });
    expect(killedRun!.step).toBe(baselineRun!.step);
    expect(killedRun!.counts).toEqual(baselineRun!.counts);
    expect(killedRun!.result).toEqual(baselineRun!.result);
    expect(await entriesIn(app, "dc_copied")).toEqual(
      await entriesIn(app, "dc_baseline")
    );
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(KILL_TEST_ENTRIES).sort()
    );
    expect(await filesIn(killedDir)).toEqual(await filesIn(baselineDir));
    expect(await filesIn(killedDir)).toEqual(
      expectedFiles(killTestInput(killedDir, "dc_copied"))
    );
  }, 600_000);

  it("stops a run cancelled half way at the end of its step, keeping what it did", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const heldEffects = { endEarly: vi.fn(async () => {}) };
    let runs: DataRuns | undefined;
    const kinds = kindsWith(async context => {
      // A person cancels while the fourth of eight steps is in flight.
      if (context.step === 3) await runs!.cancel(context.runId);
    });
    runs = runsOn(app, kinds, { heldEffects });
    const registry = new JobRegistry();
    registry.register(
      createDataRunJob({
        db: () => app.adapter,
        kinds,
        heldEffects,
      })
    );

    const run = await runs.start({
      kind: FIXTURE_KIND,
      input: input(dir, { entries: 80, files: 8 }),
    });
    await runJobsPass(app.adapter, registry, { retentionMs: null });

    const ended = await runs.get(run.id);
    // The step the cancel arrived in finished and is kept; no fifth step.
    expect(ended).toMatchObject({
      state: "cancelled",
      step: 4,
      counts: {
        entries: { done: 40, total: 80 },
        media: { done: 4, total: 8 },
      },
    });
    expect(ended!.cancelRequestedAt).toBeInstanceOf(Date);
    expect(ended!.endedAt).toBeInstanceOf(Date);
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(40).sort()
    );
    expect(Object.keys(await filesIn(dir))).toHaveLength(4);
    expect(heldEffects.endEarly).toHaveBeenCalledTimes(1);
    expect(heldEffects.endEarly).toHaveBeenCalledWith(
      run.id,
      expect.anything()
    );
    // Nothing more is queued, and a later pass leaves it as it is.
    expect(await pendingPasses(app, run.id)).toEqual([]);
    await runJobsPass(app.adapter, registry, { retentionMs: null });
    expect((await runs.get(run.id))!.step).toBe(4);
  });

  it("picks a failed run up again where it stopped when resumed, and finishes it", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    // The third step fails once, as a step meeting a full disk would, while
    // a person asks the run to stop.
    let failed = false;
    let runs: DataRuns | undefined;
    const kinds = kindsWith(async context => {
      if (context.step === 2 && !failed) {
        failed = true;
        await runs!.cancel(context.runId);
        throw new Error("No space left on the device.");
      }
    });
    runs = runsOn(app, kinds);
    const registry = new JobRegistry();
    registry.register(
      createDataRunJob({
        db: () => app.adapter,
        kinds,
      })
    );

    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    await runJobsPass(app.adapter, registry, { retentionMs: null });

    // Failed at the third step, keeping the two before it.
    const stopped = await runs.get(run.id);
    expect(stopped).toMatchObject({
      state: "failed",
      step: 2,
      error: "No space left on the device.",
    });
    expect(stopped!.cancelRequestedAt).toBeInstanceOf(Date);
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(20).sort()
    );
    expect(await pendingPasses(app, run.id)).toEqual([]);

    // Resumed: queued again at its position, with a pass to take it up. The
    // stop asked for before it failed is cleared: resuming is the later word.
    const resumed = await runs.resume(run.id);
    expect(resumed).toMatchObject({
      state: "queued",
      step: 2,
      error: null,
      endedAt: null,
      cancelRequestedAt: null,
    });
    // Handed to the pass queued with the resume.
    const [next] = await pendingPasses(app, run.id);
    expect(resumed.runnerId).toBe(next!.id);

    await runJobsPass(app.adapter, registry, { retentionMs: null });
    const ended = await runs.get(run.id);
    expect(ended).toMatchObject({ state: "done", step: 3, error: null });
    // Every entry once and every file whole: nothing skipped or redone twice.
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
    expect(await filesIn(dir)).toEqual(expectedFiles(input(dir)));
    expect(await pendingPasses(app, run.id)).toEqual([]);

    // A finished run is not resumed.
    await expect(runs.resume(run.id)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("leaves a run to the pass it was handed to when the pass before is run again", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(() => clock.advance(3_000));
    const runs = runsOn(app, kinds, { now: clock.now });
    const registry = new JobRegistry();
    registry.register(
      createDataRunJob({
        db: () => app.adapter,
        kinds,
        now: clock.now,
        marginMs: 2_000,
      })
    );

    // 30 steps of 3 s: seven to a 25-second pass.
    const fixture = input(dir, { entries: 300, files: 30 });
    const run = await runs.start({ kind: FIXTURE_KIND, input: fixture });
    const [first] = await pendingPasses(app, run.id);
    const pass = () =>
      runJobsPass(app.adapter, registry, {
        now: clock.now,
        maxDurationMs: 25_000,
        retentionMs: null,
      });
    await pass();

    // The first pass handed the run to the second as it queued it.
    const handed = await runs.get(run.id);
    const [second] = await pendingPasses(app, run.id);
    expect(handed).toMatchObject({ state: "running", step: 7 });
    expect(second!.id).not.toBe(first!.id);
    expect(handed!.runnerId).toBe(second!.id);

    // The first pass run again, as the jobs runner does when a pass dies
    // after queuing the next and before its own job is marked done: it
    // takes no step, and queues nothing.
    const again = await runSteps(stepDeps(app, kinds, { now: clock.now }), {
      runId: run.id,
      runner: passRunner(first!.id, { generation: 0, attempt: 2 }),
      deadline: new Date(clock.now().getTime() + 25_000),
    });
    expect(again).toEqual({ outcome: "lost", steps: 0 });
    expect((await runs.get(run.id))!.step).toBe(7);
    expect(await pendingPasses(app, run.id)).toHaveLength(1);
    // Nor could its save land, had it read the run before the hand-over:
    // a step's save is fenced on the runner that holds the run.
    const stale = await new RunsRepository(app.adapter).commitStep(
      run.id,
      7,
      passRunner(first!.id, { generation: 0, attempt: 1 }).id,
      { position: { entry: 80, file: 8 }, stage: "copying", counts: {} },
      undefined,
      clock.now()
    );
    expect(stale).toBe(false);
    expect((await runs.get(run.id))!.step).toBe(7);

    // The second pass, and those after it, finish the run whole.
    for (let n = 0; n < 10; n += 1) {
      if ((await runs.get(run.id))!.state === "done") break;
      await pass();
    }
    expect(await runs.get(run.id)).toMatchObject({ state: "done", step: 30 });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(300).sort()
    );
    expect(await filesIn(dir)).toEqual(expectedFiles(fixture));
  });

  it("waits, spending no attempts, for an instance that knows the run's kind", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith();
    const runs = runsOn(app, kinds, { now: clock.now });
    // An instance not replaced yet in a rolling deploy: it runs data run
    // passes but does not know this kind.
    const older = new JobRegistry();
    older.register(
      createDataRunJob({
        db: () => app.adapter,
        kinds: new RunKindRegistry(),
        now: clock.now,
      })
    );
    const newer = new JobRegistry();
    newer.register(
      createDataRunJob({ db: () => app.adapter, kinds, now: clock.now })
    );
    const pass = (registry: JobRegistry) =>
      runJobsPass(app.adapter, registry, { now: clock.now, retentionMs: null });

    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    // More passes on older instances than a job has attempts.
    for (let n = 0; n < 7; n += 1) {
      await pass(older);
      const [waiting] = await pendingPasses(app, run.id);
      expect(waiting!.runAt).toEqual(
        new Date(clock.now().getTime() + UNKNOWN_KIND_RETRY_MS)
      );
      expect(await pendingPasses(app, run.id)).toHaveLength(1);
      expect(await runs.get(run.id)).toMatchObject({
        state: "queued",
        step: 0,
      });
      clock.advance(UNKNOWN_KIND_RETRY_MS);
    }
    // None of those passes failed: each queued the next and ended.
    const passes = await new JobsRepository(app.adapter).listRecent({
      limit: 50,
      slug: DATA_RUN_JOB_SLUG,
    });
    expect(passes.filter(job => job.state === "failed")).toEqual([]);

    // A newer instance takes it up and finishes it.
    await pass(newer);
    expect(await runs.get(run.id)).toMatchObject({ state: "done", step: 3 });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
  });

  it("does not start a queued run whose cancel was recorded after a runner read it", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const kinds = kindsWith();
    const runs = runsOn(app, kinds);
    const repo = new RunsRepository(app.adapter);
    const registry = new JobRegistry();
    registry.register(createDataRunJob({ db: () => app.adapter, kinds }));

    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    // A runner reads the run; a person's cancel is recorded; the runner then
    // tries to start it from what it read.
    const read = (await repo.get(run.id))!;
    expect(await repo.requestCancel(run.id, new Date())).toBe(true);
    expect(await repo.markRunning(read, "late-runner", new Date())).toBe(false);
    expect(await runs.get(run.id)).toMatchObject({
      state: "queued",
      runnerId: read.runnerId,
    });

    // The pass then cancels it, having taken no step.
    await runJobsPass(app.adapter, registry, { retentionMs: null });
    expect(await runs.get(run.id)).toMatchObject({
      state: "cancelled",
      step: 0,
    });
    expect(await entriesIn(app, "dc_copied")).toEqual([]);
  });

  it("says no runner is set up while scheduled work is late, by the site's one rule, and stops once a runner takes the run up", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith();
    const runs = runsOn(app, kinds, { now: clock.now });
    // A new site: it first started as the run was queued.
    await recordSiteFirstStarted(
      new MetaService(app.adapter, consoleLogger),
      clock.now()
    );
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const local = await runs.start({
      kind: FIXTURE_KIND,
      input: input(await folder()),
      runsIn: "local",
    });
    expect(run.noRunner).toBeNull();

    // Its pass has been due for longer than scheduled work may wait, but a
    // new site has its first hour to set a runner up.
    clock.advance(SCHEDULED_WORK_LATE_AFTER_MS + 60_000);
    expect((await runs.get(run.id))!.noRunner).toBeNull();

    clock.advance(NEW_SITE_GRACE_MS);
    const waiting = await runs.get(run.id);
    expect(waiting).toMatchObject({
      state: "queued",
      noRunner: { level: "late", docs: SCHEDULED_WORK_DOCS },
    });
    // A list says the same; a run in the CLI's own process waits for no
    // runner and never says it.
    const listed = await runs.list({ limit: 10 });
    expect(listed.find(r => r.id === run.id)!.noRunner).toEqual(
      waiting!.noRunner
    );
    expect(listed.find(r => r.id === local.id)!.noRunner).toBeNull();

    // Under `next dev` nobody runs a cron, and the rule says nothing.
    vi.stubEnv("NODE_ENV", "development");
    expect((await runs.get(run.id))!.noRunner).toBeNull();
    vi.unstubAllEnvs();

    const registry = new JobRegistry();
    registry.register(
      createDataRunJob({ db: () => app.adapter, kinds, now: clock.now })
    );
    await runJobsPass(app.adapter, registry, {
      now: clock.now,
      retentionMs: null,
    });
    expect(await runs.get(run.id)).toMatchObject({
      state: "done",
      noRunner: null,
    });
  });

  it("lets a later attempt at a pass take the run over, and the attempt it replaced then saves nothing", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const runs = runsOn(app, kindsWith());
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const [pass] = await pendingPasses(app, run.id);
    const first = passRunner(pass!.id, { generation: 0, attempt: 1 });
    const second = passRunner(pass!.id, { generation: 0, attempt: 2 });

    // The first attempt goes quiet in the middle of the second step; the
    // jobs runner starts a second attempt at the same job, which gets as far
    // as the same step's work before the first one wakes.
    let secondAtStep: () => void = () => {};
    const secondReached = new Promise<void>(resolve => {
      secondAtStep = resolve;
    });
    let firstEnded: () => void = () => {};
    const firstDone = new Promise<void>(resolve => {
      firstEnded = resolve;
    });
    let secondRun: Promise<unknown> | undefined;
    // Told apart by the order they reach the step, not by their names: the
    // names are what is under test.
    let atStep = 0;
    const kinds = kindsWith(async context => {
      if (context.step !== 1) return;
      atStep += 1;
      if (atStep === 1) {
        secondRun = runSteps(stepDeps(app, kinds), {
          runId: run.id,
          runner: second,
          deadline: null,
        });
        await secondReached;
      } else if (atStep === 2) {
        secondAtStep();
        await firstDone;
      }
    });

    const firstResult = await runSteps(stepDeps(app, kinds), {
      runId: run.id,
      runner: first,
      deadline: null,
    });
    firstEnded();
    // The first attempt's save of the step it was in lands nothing: the run
    // is the second's from before that step.
    expect(firstResult).toEqual({ outcome: "lost", steps: 1 });
    expect(await secondRun).toEqual({ outcome: "done", steps: 2 });
    expect(await runs.get(run.id)).toMatchObject({
      state: "done",
      step: 3,
      runnerId: second.id,
    });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
  });

  it("does not let a cancel that finds the run just started release anything before the runner stops it", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const kinds = kindsWith();
    const heldEffects = { endEarly: vi.fn(async () => {}) };
    const repo = new RunsRepository(app.adapter);
    const run = await runsOn(app, kinds).start({
      kind: FIXTURE_KIND,
      input: input(dir),
    });
    // A runner takes the queued run up right after the person's cancel has
    // read it as queued.
    let raced = false;
    const racing = adapterWith(app, {
      afterRunsRead: async rows => {
        if (raced || rows[0]?.state !== "queued") return;
        raced = true;
        expect(await repo.markRunning(rows[0], "pass#1", new Date())).toBe(
          true
        );
      },
    });
    const runs = runsOn(app, kinds, { heldEffects, adapter: racing });

    const asked = await runs.cancel(run.id);
    // Asked, not stopped: a step may be in flight, so nothing is released.
    expect(asked).toMatchObject({ state: "running", runnerId: "pass#1" });
    expect(asked.cancelRequestedAt).toBeInstanceOf(Date);
    expect(heldEffects.endEarly).not.toHaveBeenCalled();

    // The runner stops it before its first step, and releases then.
    expect(
      await runSteps(stepDeps(app, kinds, { heldEffects }), {
        runId: run.id,
        runner: plainRunner("pass#1"),
        deadline: null,
      })
    ).toEqual({ outcome: "cancelled", steps: 0 });
    expect(heldEffects.endEarly).toHaveBeenCalledTimes(1);
    expect(await entriesIn(app, "dc_copied")).toEqual([]);
  });

  it("stops a run whose kind is gone from every instance when it is cancelled", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(() => clock.advance(1_000));
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    // An instance that knows the kind takes one step and hands the run on.
    const [pass] = await pendingPasses(app, run.id);
    await runJobsPass(
      app.adapter,
      registryOf(app, kinds, { now: clock.now, marginMs: 0 }),
      { now: clock.now, maxDurationMs: 1_500, retentionMs: null }
    );
    const handed = (await runs.get(run.id))!;
    expect(handed).toMatchObject({ state: "running", step: 1 });
    expect(handed.runnerId).not.toBe(pass!.id);

    // A cancel asked for as its last step ended, too late for that pass to
    // see: recorded on the run. Every instance left has lost the kind.
    await new RunsRepository(app.adapter).requestCancel(run.id, clock.now());
    expect(await runs.get(run.id)).toMatchObject({ state: "running" });
    await runJobsPass(
      app.adapter,
      registryOf(app, new RunKindRegistry(), { now: clock.now }),
      { now: clock.now, retentionMs: null }
    );
    expect(await runs.get(run.id)).toMatchObject({
      state: "cancelled",
      step: 1,
    });
    expect(await pendingPasses(app, run.id)).toEqual([]);
  });

  it("stops a run between two passes at once when it is cancelled, and its next pass takes no step", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(() => clock.advance(1_000));
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    await runJobsPass(
      app.adapter,
      registryOf(app, kinds, { now: clock.now, marginMs: 0 }),
      { now: clock.now, maxDurationMs: 1_500, retentionMs: null }
    );
    expect(await runs.get(run.id)).toMatchObject({
      state: "running",
      step: 1,
      runnerStopped: false,
      cancelsAtOnce: true,
    });

    expect(await runs.cancel(run.id)).toMatchObject({
      state: "cancelled",
      step: 1,
    });
    await runJobsPass(app.adapter, registryOf(app, kinds, { now: clock.now }), {
      now: clock.now,
      retentionMs: null,
    });
    expect(await runs.get(run.id)).toMatchObject({
      state: "cancelled",
      step: 1,
    });
    expect(await pendingPasses(app, run.id)).toEqual([]);
  });

  it("keeps a wait with the step that asked for it, when the runner stops right after saving it", async () => {
    const app = await boot(dialect);
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const taken: number[] = [];
    const kinds = waitingKinds(taken);
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: WAITING_KIND, input: {} });
    const jobId = passJobOf(run.runnerId);
    if (jobId === null) throw new Error("the run was handed to no pass");

    // The process stops once the step is saved: nothing more reaches the database.
    let saves = 0;
    const stopping = new Proxy(app.adapter, {
      get(target, property) {
        if (property === "transaction") {
          return (work: Parameters<typeof target.transaction>[0]) => {
            saves += 1;
            if (saves > 1) throw new Error("the process stopped");
            return target.transaction(work);
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const pass = { runId: run.id, jobId };
    await recordAttempt(app, jobId, 1);
    await runPassAttempt(
      app,
      kinds,
      { ...pass, attempt: 1 },
      clock.now,
      stopping
    ).catch(() => undefined);
    expect(taken).toEqual([0]);

    // The jobs runner takes the job again a minute later: the run still waits.
    clock.advance(60_000);
    await recordAttempt(app, jobId, 2);
    await runPassAttempt(app, kinds, { ...pass, attempt: 2 }, clock.now);
    expect(taken).toEqual([0]);
    const waiting = await runs.get(run.id);
    expect(waiting).toMatchObject({ state: "running", step: 1 });
    const next = (await pendingPasses(app, run.id)).filter(
      job => job.id !== jobId
    );
    expect(next.map(job => job.id)).toEqual([waiting?.runnerId]);
    expect(next[0]?.runAt?.getTime()).toBe(
      Date.parse("2026-12-03T11:00:00.000Z")
    );
  });

  it("holds a run that waits for its next pass until that pass is due, past the hold of a step", async () => {
    const app = await boot(dialect);
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = waitingKinds([]);
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: WAITING_KIND, input: {} });
    const pass = () =>
      runJobsPass(app.adapter, registryOf(app, kinds, { now: clock.now }), {
        now: clock.now,
        retentionMs: null,
      });
    await pass();

    // Longer than a runner holds a run past its last step, and still waiting.
    clock.advance(RUN_HOLD_MS + 60_000);
    await pass();
    expect(await runs.get(run.id)).toMatchObject({
      state: "running",
      step: 1,
      runnerStopped: false,
    });
    await expect(runs.resume(run.id)).rejects.toMatchObject({
      code: "CONFLICT",
    });

    // Its pass never came: only then has its runner stopped (the control).
    clock.advance(HOUR_MS);
    expect((await runs.get(run.id))?.runnerStopped).toBe(true);
  });

  it("stops a run at once when its step paused it, or put it off, just as the cancel was asked", async () => {
    const app = await boot(dialect);
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = waitingKinds([]);
    const repo = new RunsRepository(app.adapter);
    const step = { position: {}, stage: "waiting", counts: {} };
    for (const ends of ["paused", "later"] as const) {
      const run = await runsOn(app, kinds, { now: clock.now }).start({
        kind: WAITING_KIND,
        input: {},
      });
      expect(await repo.markRunning(run, "job#0.1", clock.now())).toBe(true);

      // The step's save lands after the cancel read the run, and before its
      // request is recorded: that runner never sees the request.
      let landed = false;
      const adapter = adapterWith(app, {
        beforeUpdate: async data => {
          if (landed || !data.cancel_requested_at) return;
          landed = true;
          await repo.commitStep(
            run.id,
            0,
            "job#0.1",
            ends === "paused" ? { ...step, paused: true } : step,
            ends === "paused"
              ? undefined
              : async tx => {
                  await repo.passOn(
                    tx,
                    run.id,
                    { holder: "job#0.1", job: "job" },
                    "job-2",
                    clock.now(),
                    new Date(clock.now().getTime() + HOUR_MS)
                  );
                },
            clock.now()
          );
        },
      });
      const runs = runsOn(app, kinds, { now: clock.now, adapter });
      expect(await runs.cancel(run.id), ends).toMatchObject({
        state: "cancelled",
        step: 1,
      });
      expect(landed, ends).toBe(true);
    }
  });

  it("queues no second pass when a pass that handed a waiting run on is run again", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const runs = runsOn(app, kindsWith(), { now: clock.now });
    const repo = new RunsRepository(app.adapter);
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const [first] = await pendingPasses(app, run.id);

    // An instance that does not know the kind hands the queued run on.
    await runJobsPass(
      app.adapter,
      registryOf(app, new RunKindRegistry(), { now: clock.now }),
      { now: clock.now, retentionMs: null }
    );
    const [second] = await pendingPasses(app, run.id);
    expect(await runs.get(run.id)).toMatchObject({
      state: "queued",
      runnerId: second!.id,
    });

    // The first pass run again meets the same kind and tries to hand the
    // run on once more: refused, as the run went to the second pass.
    const handedAgain = await app.adapter.transaction(tx =>
      repo.passOn(
        tx,
        run.id,
        {
          holder: passRunner(first!.id, { generation: 0, attempt: 2 }).id,
          job: first!.id,
        },
        "a-second-successor",
        clock.now()
      )
    );
    expect(handedAgain).toBe(false);
    expect(await runs.get(run.id)).toMatchObject({ runnerId: second!.id });

    // Nor does it take the run up, on an instance that knows the kind: the
    // run was handed to the second pass.
    const during = vi.fn();
    await recordAttempt(app, first!.id, 2);
    await runPassAttempt(
      app,
      kindsWith(during),
      { jobId: first!.id, attempt: 2, runId: run.id },
      clock.now
    );
    expect(during).not.toHaveBeenCalled();
    expect(await runs.get(run.id)).toMatchObject({
      state: "queued",
      step: 0,
      runnerId: second!.id,
    });
    expect(await pendingPasses(app, run.id)).toHaveLength(1);
  });

  it("resumes a run whose first pass was withdrawn before it started, once the hand-over's hold lapses", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith();
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const [first] = await pendingPasses(app, run.id);
    // A person cancels the run's first pass in the jobs list before it ran.
    expect(
      await new JobsRepository(app.adapter).withdrawUnclaimed(first!.id)
    ).toBe(true);

    // While the hand-over's hold stands, it reads as a pass still to come.
    await expect(runs.resume(run.id)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    clock.advance(RUN_HOLD_MS);
    expect((await runs.get(run.id))!.runnerStopped).toBe(true);

    const resumed = await runs.resume(run.id);
    const [next] = await pendingPasses(app, run.id);
    expect(next!.id).not.toBe(first!.id);
    expect(resumed).toMatchObject({ state: "queued", runnerId: next!.id });
    await runJobsPass(app.adapter, registryOf(app, kinds, { now: clock.now }), {
      now: clock.now,
      retentionMs: null,
    });
    expect(await runs.get(run.id)).toMatchObject({ state: "done", step: 3 });
  });

  it("resumes a waiting run whose next pass never came, once the hand-over's hold lapses", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith();
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });

    // An instance without the kind hands the run to a next pass, and that
    // pass's job is then withdrawn: no pass is left to take the run up.
    await runJobsPass(
      app.adapter,
      registryOf(app, new RunKindRegistry(), { now: clock.now }),
      { now: clock.now, retentionMs: null }
    );
    const [handed] = await pendingPasses(app, run.id);
    expect(await runs.get(run.id)).toMatchObject({
      state: "queued",
      runnerId: handed!.id,
      runnerStopped: false,
    });
    expect(
      await new JobsRepository(app.adapter).withdrawUnclaimed(handed!.id)
    ).toBe(true);

    // While the hand-over's hold stands, the pass may still come.
    await expect(runs.resume(run.id)).rejects.toMatchObject({
      code: "CONFLICT",
    });

    clock.advance(RUN_HOLD_MS);
    expect((await runs.get(run.id))!.runnerStopped).toBe(true);
    const resumed = await runs.resume(run.id);
    const [next] = await pendingPasses(app, run.id);
    expect(resumed).toMatchObject({ state: "queued", runnerId: next!.id });
    await runJobsPass(app.adapter, registryOf(app, kinds, { now: clock.now }), {
      now: clock.now,
      retentionMs: null,
    });
    expect(await runs.get(run.id)).toMatchObject({ state: "done", step: 3 });
  });

  it("keeps a step's error whole, however long, and marks the run failed", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    // Longer than MySQL's TEXT holds.
    const message = `The source answered: ${"x".repeat(70_000)}`;
    const kinds = kindsWith(context => {
      if (context.step === 1) throw new Error(message);
    });
    const runs = runsOn(app, kinds);
    const run = await runs.start({
      kind: FIXTURE_KIND,
      input: input(dir),
      runsIn: "local",
    });

    expect(
      await runSteps(stepDeps(app, kinds), {
        runId: run.id,
        runner: plainRunner("runner-1"),
        deadline: null,
      })
    ).toEqual({ outcome: "failed", steps: 1 });
    const failed = (await runs.get(run.id))!;
    expect(failed).toMatchObject({ state: "failed", step: 1 });
    expect(failed.error).toBe(message);
  });

  it("takes a run up again when a person retries its pass job that ran out of attempts", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(() => clock.advance(1_000));
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const [pass] = await pendingPasses(app, run.id);

    // Its fifth attempt took a step, then the job ran out of attempts
    // handing the run on: the run is held by that attempt.
    expect(
      await runSteps(stepDeps(app, kinds, { now: clock.now }), {
        runId: run.id,
        runner: passRunner(pass!.id, { generation: 0, attempt: 5 }),
        deadline: new Date(clock.now().getTime() + 1_500),
        marginMs: 0,
      })
    ).toEqual({ outcome: "more", steps: 1 });

    // A person's Retry starts a new generation, well inside the run's hold.
    const retriedAt = clock.now();
    await recordAttempt(app, pass!.id, 1, retriedAt);
    const retried = passRunner(pass!.id, {
      generation: retriedAt.getTime(),
      attempt: 1,
    });
    // Its first attempt takes the run over and takes a step...
    expect(
      await runSteps(stepDeps(app, kinds, { now: clock.now }), {
        runId: run.id,
        runner: retried,
        deadline: new Date(clock.now().getTime() + 1_500),
        marginMs: 0,
      })
    ).toEqual({ outcome: "more", steps: 1 });
    // ...and an attempt 1 from before the Retry, still alive, cannot take
    // it back, though it carries the same attempt number.
    expect(
      await runSteps(stepDeps(app, kinds, { now: clock.now }), {
        runId: run.id,
        runner: passRunner(pass!.id, { generation: 0, attempt: 1 }),
        deadline: null,
      })
    ).toEqual({ outcome: "lost", steps: 0 });

    // The Retry's attempt, through the job's own handler, carries the run on
    // to the end.
    await runPassAttempt(
      app,
      kinds,
      { jobId: pass!.id, attempt: 1, runId: run.id },
      clock.now
    );
    expect(await runs.get(run.id)).toMatchObject({
      state: "done",
      step: 3,
      runnerId: retried.id,
    });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
  });

  it("takes no step in an attempt the jobs runner has moved past", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const during = vi.fn();
    const kinds = kindsWith(during);
    const runs = runsOn(app, kinds);
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const [pass] = await pendingPasses(app, run.id);

    // The second attempt went quiet before it read the run, and the jobs
    // runner started a third.
    await recordAttempt(app, pass!.id, 3);
    await runPassAttempt(app, kinds, {
      jobId: pass!.id,
      attempt: 2,
      runId: run.id,
    });
    expect(during).not.toHaveBeenCalled();
    expect(await runs.get(run.id)).toMatchObject({
      state: "queued",
      step: 0,
      runnerId: pass!.id,
    });

    // The third takes it.
    await runPassAttempt(app, kinds, {
      jobId: pass!.id,
      attempt: 3,
      runId: run.id,
    });
    expect(await runs.get(run.id)).toMatchObject({ state: "done", step: 3 });
  });

  it("lets a run whose runner stopped part-way be resumed or cancelled once its hold lapses", async () => {
    const app = await boot(dialect);
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(() => clock.advance(1_000));
    const heldEffects = { endEarly: vi.fn(async () => {}) };
    const runs = runsOn(app, kinds, { now: clock.now, heldEffects });
    const jobs = new JobsRepository(app.adapter);

    // Two runs whose pass took a step and then ran out of attempts handing
    // them on: each is running, held by the last attempt, with no pass to
    // come.
    const stranded = async (table: string) => {
      const run = await runs.start({
        kind: FIXTURE_KIND,
        input: input(await folder(), { table }),
      });
      const [pass] = await pendingPasses(app, run.id);
      expect(
        await runSteps(stepDeps(app, kinds, { now: clock.now }), {
          runId: run.id,
          runner: passRunner(pass!.id, { generation: 0, attempt: 5 }),
          deadline: new Date(clock.now().getTime() + 1_500),
          marginMs: 0,
        })
      ).toEqual({ outcome: "more", steps: 1 });
      expect(await jobs.withdrawUnclaimed(pass!.id)).toBe(true);
      return run.id;
    };
    const resumedId = await stranded("dc_copied");
    const cancelledId = await stranded("dc_baseline");

    // While its hold stands, it may still be at work: not resumed, and a
    // cancel is only asked.
    await expect(runs.resume(resumedId)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await runs.get(resumedId)).toMatchObject({
      state: "running",
      runnerStopped: false,
    });

    clock.advance(RUN_HOLD_MS);
    expect((await runs.get(resumedId))!.runnerStopped).toBe(true);

    const resumed = await runs.resume(resumedId);
    const [next] = await pendingPasses(app, resumedId);
    expect(resumed).toMatchObject({
      state: "queued",
      step: 1,
      runnerId: next!.id,
      runnerStopped: false,
    });
    await runJobsPass(app.adapter, registryOf(app, kinds, { now: clock.now }), {
      now: clock.now,
      retentionMs: null,
    });
    expect(await runs.get(resumedId)).toMatchObject({
      state: "done",
      step: 3,
    });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );

    // No step is in flight, so a cancel stops it at once.
    expect(await runs.cancel(cancelledId)).toMatchObject({
      state: "cancelled",
      step: 1,
    });
    expect(heldEffects.endEarly).toHaveBeenCalledTimes(1);
  });

  it("runs a CLI run's passes in its own process with its progress on the terminal, recorded for the jobs runner like any other", async () => {
    const app = await boot(dialect);
    await account(app, "user-1", "Ada", minute(1));
    const dir = await folder();
    const lines: string[] = [];
    // A pass takes one step, so each step's progress is read and shown. The first step outlasts
    // several reads made while it runs, which find the run taken up but not yet moved: a line
    // the person has already read is not written again.
    const clock = testClock("2026-12-03T10:00:00.000Z");

    const run = await runDataRunLocally(
      {
        db: app.adapter,
        kinds: kindsWith(async context => {
          clock.advance(1_000);
          if (context.step === 0) await sleep(50);
        }),
        write: line => lines.push(line),
        now: clock.now,
        marginMs: 0,
        passMs: 1_500,
        pollMs: 5,
      },
      {
        kind: FIXTURE_KIND,
        input: input(dir),
        startedBy: "user-1",
        startedWith: { kind: "local-owner" },
      }
    );

    expect(lines).toEqual([
      `Started ${FIXTURE_KIND} run ${run.id}.`,
      "copying: entries 0 of 30, media 0 of 3",
      "copying: entries 10 of 30, media 1 of 3",
      "copying: entries 20 of 30, media 2 of 3",
      "done: entries 30 of 30, media 3 of 3",
      `Done. Run ${run.id}.`,
    ]);
    const stored = await new RunsRepository(app.adapter).get(run.id);
    expect(stored).toMatchObject({
      state: "done",
      runsIn: "jobs",
      startedBy: "user-1",
      step: 3,
      result: { entries: 30, files: 3 },
    });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
  });

  it("stops waiting for a CLI run on Ctrl+C, leaving the run unfinished, and picks it up again to the end", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const lines: string[] = [];
    const stop = new AbortController();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(context => {
      clock.advance(1_000);
      if (context.step === 1) stop.abort();
    });
    const deps = {
      db: app.adapter,
      kinds,
      write: (line: string) => lines.push(line),
      now: clock.now,
      marginMs: 0,
      passMs: 1_500,
    };

    const run = await runDataRunLocally(
      { ...deps, signal: stop.signal },
      { kind: FIXTURE_KIND, input: input(dir) }
    );

    expect(lines.slice(-3)).toEqual([
      `Stopped waiting. Run ${run.id} goes on in the background.`,
      `  Check it:  nextly jobs get ${run.id}`,
      `  Cancel it: nextly jobs cancel ${run.id}`,
    ]);
    // Unfinished and never asked to stop: the pass under way ends as it would have, and hands
    // the run to the next pass, for any runner to take.
    const left = await handedOn(runsOn(app, kinds, { now: clock.now }), run.id);
    expect(left).toMatchObject({
      state: "running",
      step: 2,
      cancelRequestedAt: null,
    });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(20).sort()
    );

    // Picked up again here, as `nextly jobs resume` does on this machine: to the end, and no
    // step taken twice.
    const ended = await continueDataRunLocally(deps, run.id);
    expect(ended).toMatchObject({ state: "done", step: 3, runsIn: "jobs" });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
  });

  it("takes no step of a CLI run whose wait was stopped before its first step, and asks nothing of it", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const lines: string[] = [];
    const stop = new AbortController();
    stop.abort();
    // Any stop request the wait wrote, which it must never write.
    const stopsAsked: unknown[] = [];
    const watched = adapterWith(app, {
      beforeUpdate: data => {
        if ("cancel_requested_at" in data) stopsAsked.push(data);
        return Promise.resolve();
      },
    });

    const run = await runDataRunLocally(
      {
        db: watched,
        kinds: kindsWith(),
        write: line => lines.push(line),
        signal: stop.signal,
      },
      { kind: FIXTURE_KIND, input: input(dir) }
    );

    expect(run).toMatchObject({ state: "queued", step: 0 });
    expect(stopsAsked).toEqual([]);
    expect(await entriesIn(app, "dc_copied")).toEqual([]);
    expect(lines.at(-1)).toBe(`  Cancel it: nextly jobs cancel ${run.id}`);
  });

  it("picks a CLI run up again once the pass its stopped process held has let go of it", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith(() => clock.advance(1_000));
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const pass = passJobOf(run.runnerId);
    if (pass === null) throw new Error("the run was handed to no pass");
    // A CLI process claims the run's pass, takes one step, and is closed part-way through the
    // pass: the pass's lease and the run both still name it.
    await new JobsRepository(app.adapter).claimForRun(
      pass,
      "closed-process",
      clock.now(),
      30_000
    );
    await recordAttempt(app, pass, 1);
    expect(
      await runSteps(stepDeps(app, kinds, { now: clock.now }), {
        runId: run.id,
        runner: passRunner(pass, { generation: 0, attempt: 1 }),
        deadline: new Date(clock.now().getTime() + 1_500),
        marginMs: 0,
      })
    ).toEqual({ outcome: "more", steps: 1 });

    const lines: string[] = [];
    const deps = {
      db: app.adapter,
      kinds,
      write: (line: string) => lines.push(line),
      now: clock.now,
      pollMs: 1,
    };
    // While that lease stands, nothing here may take the pass: the wait finds nothing to run.
    const waiting = new AbortController();
    setTimeout(() => waiting.abort(), 100);
    const held = await continueDataRunLocally(
      { ...deps, signal: waiting.signal },
      run.id
    );
    expect(held).toMatchObject({ state: "running", step: 1 });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(10).sort()
    );

    // Once the lease lapses, long before the run's own hold would, the pass is taken over here.
    clock.advance(30_001);
    expect(30_001).toBeLessThan(RUN_HOLD_MS);
    const ended = await continueDataRunLocally(deps, run.id);
    expect(ended).toMatchObject({ state: "done", step: 3, runsIn: "jobs" });
    expect(lines.filter(line => line.startsWith("Picking up"))).toEqual([
      `Picking up ${FIXTURE_KIND} run ${run.id} at step 1.`,
      `Picking up ${FIXTURE_KIND} run ${run.id} at step 1.`,
    ]);
    expect(lines.at(-1)).toBe(`Done. Run ${run.id}.`);
    // Every entry once: the step taken before the process closed is not taken again.
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );

    // A run that does not exist is refused, and so is one recorded for an earlier command line,
    // which no pass can run.
    await expect(
      continueDataRunLocally(deps, crypto.randomUUID())
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const earlier = await runs.start({
      kind: FIXTURE_KIND,
      input: input(await folder()),
      runsIn: "local",
    });
    await expect(
      continueDataRunLocally(deps, earlier.id)
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("picks up a CLI run its process left queued, before taking it up", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const kinds = kindsWith();
    const runs = runsOn(app, kinds);
    // Recorded, then the process ended before its first step.
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });

    const lines: string[] = [];
    const ended = await continueDataRunLocally(
      { db: app.adapter, kinds, write: line => lines.push(line) },
      run.id
    );

    expect(ended).toMatchObject({ state: "done", step: 3, runsIn: "jobs" });
    expect(lines[0]).toBe(
      `Picking up ${FIXTURE_KIND} run ${run.id} at step 0.`
    );
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
  });

  it("starts no pass after Ctrl+C, and asks nothing of the run", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const lines: string[] = [];
    const stop = new AbortController();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    // Any stop request the wait wrote, which it must never write.
    const stopsAsked: unknown[] = [];
    const watched = adapterWith(app, {
      beforeUpdate: data => {
        if ("cancel_requested_at" in data) stopsAsked.push(data);
        return Promise.resolve();
      },
    });
    const kinds = kindsWith(context => {
      clock.advance(1_000);
      if (context.step === 1) stop.abort();
    });

    const run = await runDataRunLocally(
      {
        db: watched,
        kinds,
        write: line => lines.push(line),
        signal: stop.signal,
        now: clock.now,
        marginMs: 0,
        passMs: 1_500,
      },
      { kind: FIXTURE_KIND, input: input(dir) }
    );

    // The pass Ctrl+C arrived in ends and hands the run on; no pass after it is started here.
    await handedOn(runsOn(app, kinds, { now: clock.now }), run.id);
    await sleep(100);
    expect(await new RunsRepository(app.adapter).get(run.id)).toMatchObject({
      state: "running",
      step: 2,
    });
    expect(await pendingPasses(app, run.id)).toHaveLength(1);
    expect(stopsAsked).toEqual([]);
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(20).sort()
    );
  });
});
