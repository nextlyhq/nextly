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

import { runDataRunLocally } from "../../../../cli/data-run-local";
import { defineCollection, text } from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { JobRegistry } from "../../../jobs/job-registry";
import { JobsRepository } from "../../../jobs/jobs-repository";
import { runJobsPass } from "../../../jobs/jobs-runner";
import {
  createDataRunJob,
  DATA_RUN_JOB_SLUG,
  UNKNOWN_KIND_RETRY_MS,
} from "../data-run-job";
import { DataRuns, NO_RUNNER_AFTER_MS } from "../data-runs";
import type { RunHeldEffects } from "../run-held-effects";
import { RunKindRegistry, type RunStepContext } from "../run-kinds";
import { runSteps } from "../run-steps";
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
  options: { now?: () => Date; heldEffects?: RunHeldEffects } = {}
): DataRuns {
  return new DataRuns({
    db: app.adapter,
    repo: new RunsRepository(app.adapter),
    kinds,
    heldEffects: options.heldEffects ?? { endEarly: async () => {} },
    ...(options.now === undefined ? {} : { now: options.now }),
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

/** The data run job's pending passes for a run. */
async function pendingPasses(app: TestNextly, runId: string) {
  const due = await new JobsRepository(app.adapter).findDue({
    now: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    limit: 100,
    slug: DATA_RUN_JOB_SLUG,
  });
  return due.filter(job => (job.input as { runId?: string }).runId === runId);
}

describe.each(getConfiguredTestDialects())("data runs (%s)", dialect => {
  it("shows a run's record while it runs: state, stage, counts and step", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const seen: DataRunRow[] = [];
    let runs: DataRuns | undefined;
    const kinds = kindsWith(async context => {
      // Read through the record, as the run page and `nextly jobs get` do,
      // in the middle of the third step.
      if (context.step === 2) {
        const run = await runs!.get(context.runId);
        if (run !== null) seen.push(run);
      }
    });
    runs = runsOn(app, kinds);

    const started = await runs.start({
      kind: FIXTURE_KIND,
      input: input(dir),
      startedBy: "user-1",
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

    await runSteps(
      {
        store: new RunsRepository(app.adapter),
        kinds,
        heldEffects: { endEarly: async () => {} },
      },
      { runId: started.id, runnerId: "test-runner", deadline: null }
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      state: "running",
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

    const passes: { startedAt: number; endedAt: number; steps: number }[] = [];
    for (let pass = 0; pass < 20; pass += 1) {
      const before = await new RunsRepository(app.adapter).get(run.id);
      if (before?.state === "done") break;
      const startedAt = clock.now().getTime();
      await runJobsPass(app.adapter, registry, {
        now: clock.now,
        maxDurationMs: 25_000,
        retentionMs: null,
      });
      const after = await new RunsRepository(app.adapter).get(run.id);
      passes.push({
        startedAt,
        endedAt: clock.now().getTime(),
        steps: (after?.step ?? 0) - (before?.step ?? 0),
      });
    }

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

    const fixture = (dir: string, table: string) =>
      // 300 short steps, so the run outlasts several kills.
      input(dir, {
        table,
        entries: KILL_TEST_ENTRIES,
        files: 300,
        fileBytes: 64 * 1024,
        entriesPerStep: 40,
        filesPerStep: 1,
        seed: "kill-test",
      });
    const kinds = kindsWith();
    const runs = runsOn(app, kinds);

    // The run the process works on, killed again and again.
    const killedDir = await folder();
    const killed = await runs.start({
      kind: FIXTURE_KIND,
      input: fixture(killedDir, "dc_copied"),
    });

    // Kill points from a fixed seed, so a failure can be run again.
    let state = 0x2611;
    const random = () => {
      state = (state * 1103515245 + 12345) % 2 ** 31;
      return state / 2 ** 31;
    };

    const child = join(__dirname, "helpers", "data-run-process.ts");
    // Everything each process printed, to show why a run did not finish.
    const log: string[] = [];
    const start = () => {
      const proc = spawn(
        process.execPath,
        ["--import", "tsx", child, dialect, url!, killed.id, "800"],
        { cwd: join(__dirname, "..", "..", "..", "..", ".."), stdio: "pipe" }
      );
      live.add(proc);
      const round = log.length;
      log.push("");
      const exited = new Promise<number | null>(resolve =>
        proc.on("exit", code => {
          live.delete(proc);
          resolve(code);
        })
      );
      // Whether it got to work: false when it exited or took a minute to
      // load instead.
      const ready = new Promise<boolean>(resolve => {
        const bound = setTimeout(() => resolve(false), 60_000);
        proc.stdout.on("data", chunk => {
          log[round] += String(chunk);
          if (log[round]!.includes("ready\n")) {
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
    };

    // The step the run had saved at each kill that landed mid-run.
    const killedAt: number[] = [];
    let code: number | null;
    try {
      for (let round = 0; round < 10; round += 1) {
        const { proc, exited, ready } = start();
        if (!(await ready)) {
          proc.kill("SIGKILL");
          await exited;
          break;
        }
        // Timed from when the process is at work, not from its start.
        const delay = 300 + Math.floor(random() * 1_500);
        const outcome = await Promise.race([
          exited.then(() => "exited" as const),
          sleep(delay).then(() => "kill" as const),
        ]);
        if (outcome === "exited") break;
        proc.kill("SIGKILL");
        await exited;
        const at = await runs.get(killed.id);
        if (at === null || at.state === "done") break;
        killedAt.push(at.step);
      }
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
      input: fixture(baselineDir, "dc_baseline"),
      runsIn: "local",
    });
    await runSteps(
      {
        store: new RunsRepository(app.adapter),
        kinds,
        heldEffects: { endEarly: async () => {} },
      },
      { runId: baseline.id, runnerId: "baseline-runner", deadline: null }
    );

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
      expectedFiles(fixture(killedDir, "dc_copied"))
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
    expect(heldEffects.endEarly).toHaveBeenCalledWith(run.id);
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
      runnerId: null,
    });
    expect(await pendingPasses(app, run.id)).toHaveLength(1);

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
    const again = await runSteps(
      {
        store: new RunsRepository(app.adapter),
        kinds,
        heldEffects: { endEarly: async () => {} },
        now: clock.now,
      },
      {
        runId: run.id,
        runnerId: first!.id,
        deadline: new Date(clock.now().getTime() + 25_000),
      }
    );
    expect(again).toEqual({ outcome: "lost", steps: 0 });
    expect((await runs.get(run.id))!.step).toBe(7);
    expect(await pendingPasses(app, run.id)).toHaveLength(1);
    // Nor could its save land, had it read the run before the hand-over:
    // a step's save is fenced on the runner that holds the run.
    const stale = await new RunsRepository(app.adapter).commitStep(
      run.id,
      7,
      first!.id,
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
      runnerId: null,
    });

    // The pass then cancels it, having taken no step.
    await runJobsPass(app.adapter, registry, { retentionMs: null });
    expect(await runs.get(run.id)).toMatchObject({
      state: "cancelled",
      step: 0,
    });
    expect(await entriesIn(app, "dc_copied")).toEqual([]);
  });

  it("marks a run no runner has started after 10 minutes, and clears the mark once one does", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const clock = testClock("2026-12-03T10:00:00.000Z");
    const kinds = kindsWith();
    const runs = runsOn(app, kinds, { now: clock.now });
    const run = await runs.start({ kind: FIXTURE_KIND, input: input(dir) });
    const local = await runs.start({
      kind: FIXTURE_KIND,
      input: input(await folder()),
      runsIn: "local",
    });

    clock.advance(NO_RUNNER_AFTER_MS - 1_000);
    expect((await runs.get(run.id))!.noRunnerAt).toBeNull();

    clock.advance(1_000);
    const waiting = await runs.get(run.id);
    expect(waiting).toMatchObject({ state: "queued" });
    expect(waiting!.noRunnerAt).toEqual(clock.now());
    // A run in the CLI's own process waits for no runner, and is not marked.
    expect(
      (await runs.list({ limit: 10 })).find(r => r.id === local.id)
    ).toMatchObject({ noRunnerAt: null });

    const registry = new JobRegistry();
    registry.register(
      createDataRunJob({
        db: () => app.adapter,
        kinds,
        now: clock.now,
      })
    );
    await runJobsPass(app.adapter, registry, {
      now: clock.now,
      retentionMs: null,
    });
    const picked = await runs.get(run.id);
    expect(picked).toMatchObject({ state: "done", noRunnerAt: null });
  });

  it("runs a run in the CLI's own process with its progress on the terminal, recorded like any other", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const lines: string[] = [];

    const run = await runDataRunLocally(
      { db: app.adapter, kinds: kindsWith(), write: line => lines.push(line) },
      { kind: FIXTURE_KIND, input: input(dir), startedBy: "user-1" }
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
      runsIn: "local",
      startedBy: "user-1",
      step: 3,
      result: { entries: 30, files: 3 },
    });
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(30).sort()
    );
  });

  it("stops a CLI run at the end of its step when the person presses Ctrl+C", async () => {
    const app = await boot(dialect);
    const dir = await folder();
    const lines: string[] = [];
    const stop = new AbortController();

    const run = await runDataRunLocally(
      {
        db: app.adapter,
        kinds: kindsWith(context => {
          if (context.step === 1) stop.abort();
        }),
        write: line => lines.push(line),
        signal: stop.signal,
      },
      { kind: FIXTURE_KIND, input: input(dir) }
    );

    expect(lines).toContain(
      "Stopping after the current step. What is done is kept."
    );
    expect(lines.at(-1)).toBe(
      `Cancelled. What it had done is kept. Run ${run.id}.`
    );
    expect(run).toMatchObject({ state: "cancelled", runsIn: "local" });
    // The step Ctrl+C arrived in finished; nothing after it ran.
    expect(run.step).toBe(2);
    expect(await entriesIn(app, "dc_copied")).toEqual(
      expectedEntries(20).sort()
    );
  });
});
