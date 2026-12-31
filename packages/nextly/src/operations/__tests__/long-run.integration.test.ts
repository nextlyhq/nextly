/**
 * Long operations and the jobs operations through the run path, on every configured dialect,
 * with the site's one run record (`DataRuns`) and the data run job's own passes:
 *
 * - a long operation started through a stub `site` door, and through the `local` door, hands its
 *   run's ID back at once (`started`), recorded for the jobs runner with no step taken; a door that
 *   keeps no runs can't start one;
 * - a stub run read part-way with `jobs get`, the same row the record's own API reads; cancelled
 *   part-way with `jobs cancel`, which reports what it had done; and read again once stopped;
 * - a failed stub run resumed with `jobs resume` going on from where it left off, its result read
 *   back in the long operation's own output shape;
 * - who may follow a run: the person who may run the operation that started it, or anyone with
 *   `manage-background-jobs`; a run someone may not follow reads as one that does not exist;
 * - `jobs list`, newest first, paged by its cursor, as `{ items, meta }`.
 *
 * What separates a correct path from a plausible broken one: a long operation whose `run` is
 * treated as its result (no job, status `done`), a run started already stepped (the ID is not
 * at once), a second record (`jobs get` disagreeing with the record's row), a cancel that throws
 * away the counts or runs another step, a resume that starts over (the first steps run twice),
 * a follow check that answers "not yours" differently from "no such run", and a cursor that
 * repeats or skips a run.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { CliError } from "../../cli/errors/cli-error";
import type { ResolvedPerson } from "../../cli/local-owner/person";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
import {
  createDataRunJob,
  passJobOf,
} from "../../domains/data/runs/data-run-job";
import { DataRuns } from "../../domains/data/runs/data-runs";
import { NO_HELD_EFFECTS } from "../../domains/data/runs/run-held-effects";
import {
  defineRunKind,
  type RunKindRegistry,
} from "../../domains/data/runs/run-kinds";
import { JobRegistry } from "../../domains/jobs/job-registry";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { JOBS_OPERATIONS } from "../core/jobs";
import { assembleOperationList, type OperationList } from "../list";
import { passesRunHere } from "../long/drive";
import type { OperationJob } from "../long/job";
import type { OperationRunsDependency } from "../long/runs";
import {
  LOCAL_AND_DEPLOY_APPROVALS,
  type ApprovalDecider,
} from "../run/approval";
import { localCaller } from "../run/local-door";
import { LOCAL_SITE } from "../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../run/request";

import { FIXTURE_COLLECTIONS, FIXTURE_POSTS } from "./local-door-fixtures";
import {
  STUB_EXPORT,
  STUB_PURGE,
  stubExportOperation,
  stubKinds,
  stubPurgeOperation,
  type StubStep,
} from "./long-run-fixtures";
import { NO_ROWS } from "./run-fixtures";

const CONFIG = { collections: FIXTURE_COLLECTIONS };

/** A kind no long operation starts, which narrows who may steer its runs. */
const STEERED_KIND = "test-steered.run";

/** A kind no long operation starts, whose runs answer who may read what they made by their input. */
const READ_KIND = "test-read.run";

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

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

function personOf(id: string, name: string): ResolvedPerson {
  return {
    kind: "person",
    userId: id,
    email: `${id}@example.test`,
    name,
    role: "",
    chosen: false,
  };
}

function gateOf(id: string, name: string): GateAnswer {
  return { kind: "person", person: personOf(id, name) };
}

/** The code of the CLI error an outcome ended with. */
function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/** A stub site door's rules: every run goes ahead, so the door is the only difference. */
const SITE_RULES: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

/**
 * A site with Ada, a super-admin; Ed, an editor who may read and update the posts; and Carol, who
 * holds nothing. Each step of a stub run calls `onStep` and moves the clock on a second, and a
 * pass takes two steps, so a test drives a run part-way one pass at a time.
 */
async function install(
  dialect: TestDialect,
  onStep?: (step: StubStep) => void | Promise<void>
) {
  t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
  const n = t;
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(
    n,
    "ed",
    await role(n, "editor", [
      ["read", FIXTURE_POSTS],
      ["update", FIXTURE_POSTS],
    ])
  );
  await account(n, "carol", "Carol", minute(3));
  const clock = testClock("2026-12-14T10:00:00.000Z");
  const steps: StubStep[] = [];
  const kinds: RunKindRegistry = stubKinds(async step => {
    steps.push(step);
    clock.advance(1_000);
    await onStep?.(step);
  });
  // A kind that narrows who may steer its runs: their starter, or someone who may update the
  // posts, on top of whoever may follow them.
  kinds.register(
    defineRunKind({
      kind: STEERED_KIND,
      start: async () => ({ position: {}, stage: "waiting", counts: {} }),
      step: async () => ({
        position: {},
        stage: "done",
        counts: {},
        finished: { result: {} },
      }),
      maySteer: async (steerer, run) => {
        if (run.input?.answers === "throws") {
          throw new Error("nobody could be asked");
        }
        if (run.input?.answers === "yes") return "yes" as unknown as boolean;
        return (
          steerer.id === run.startedBy ||
          steerer.holds(`update-${FIXTURE_POSTS}`)
        );
      },
    })
  );
  kinds.register(
    defineRunKind<{ answers: "holder" | "throws" | "yes" }, { at: number }>({
      kind: READ_KIND,
      start: async () => ({
        position: { at: 0 },
        stage: "reading",
        counts: {},
      }),
      step: async () => ({
        position: { at: 1 },
        stage: "done",
        counts: { "unread-letters": { done: 2, total: 2 } },
        finished: { result: { found: "only an editor may read this" } },
      }),
      mayRead: async (reader, asked) => {
        const answers = asked.input?.answers;
        if (answers === "throws") throw new Error("nobody could be asked");
        if (answers === "yes") return "yes" as unknown as boolean;
        return reader.holds(`update-${FIXTURE_POSTS}`);
      },
    })
  );
  const adapter = adapterOf(n);
  const record = new DataRuns({
    adapter,
    kinds,
    heldEffects: NO_HELD_EFFECTS,
    now: clock.now,
  });
  const list = await assembleOperationList({
    core: [...JOBS_OPERATIONS, stubExportOperation, stubPurgeOperation],
  });
  const runs: OperationRunsDependency = {
    record,
    operations: list.operations,
  };
  const jobs = new JobRegistry();
  jobs.register(
    createDataRunJob({ db: () => adapter, kinds, now: clock.now, marginMs: 0 })
  );
  // A pass gets two and a half seconds: two steps of a second each, then it hands on.
  const runPass = passesRunHere(adapter, jobs, {
    now: clock.now,
    maxDurationMs: 2_500,
  });
  return {
    n,
    adapter,
    list,
    record,
    runs,
    steps,
    clock,
    runPass,
    /** Runs the pass the run waits on now, here. */
    passOf: async (id: string) => {
      const run = await record.get(id);
      const pass = passJobOf(run?.runnerId ?? null);
      if (pass === null) throw new Error(`run ${id} waits on no pass`);
      expect(await runPass(pass)).toBe(true);
    },
    ada: localCaller(adapter, gateOf("ada", "Ada"), CONFIG),
    ed: localCaller(adapter, gateOf("ed", "Ed"), CONFIG),
    carol: localCaller(adapter, gateOf("carol", "Carol"), CONFIG),
  };
}

type Site = Awaited<ReturnType<typeof install>>;

/** A run through `door`, as `caller`, with the site's runs. */
function run(
  site: Pick<Site, "list" | "runs">,
  operation: string,
  input: unknown,
  caller: RunCaller,
  door: "local" | "site" = "local"
): Promise<OperationRunOutcome> {
  return site.list.run(
    { operation, input, door, caller },
    {
      activity: NO_ROWS,
      approval: door === "site" ? SITE_RULES : LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
      runs: site.runs,
      // What a site's door resolves its caller from, and says for a run to be held to.
      ...(door === "site"
        ? { startedWith: { kind: "session", sessionEpoch: 0 } as const }
        : {}),
    }
  );
}

/** A long operation started, as `caller`, and its job. */
async function started(
  site: Site,
  operation: string,
  items: number,
  caller: RunCaller
): Promise<OperationJob> {
  const outcome = await run(site, operation, { items }, caller);
  expect(outcome, operation).toMatchObject({ status: "started", exitCode: 0 });
  if (outcome.job === undefined) throw new Error("no job");
  return outcome.job;
}

describe.each(getConfiguredTestDialects())("long runs (%s)", dialect => {
  it("starts a long operation as a background run and hands its ID back at once, through a stub site door and the local door alike", async () => {
    const site = await install(dialect);
    const recorded: unknown[] = [];
    for (const door of ["site", "local"] as const) {
      const outcome = await run(site, STUB_EXPORT, { items: 3 }, site.ed, door);
      expect(outcome, door).toMatchObject({
        status: "started",
        exitCode: 0,
        result: null,
        job: {
          operation: STUB_EXPORT,
          state: "queued",
          counts: [{ name: "items", done: 0, total: 3 }],
          startedBy: "ed",
        },
      });
      const id = outcome.job?.id ?? "";
      const row = await site.record.get(id);
      // One record: the row the run path made is the site's own run, for the jobs runner, and
      // its plan's fingerprint is kept with it.
      expect(row).toMatchObject({
        id,
        kind: STUB_EXPORT,
        state: "queued",
        runsIn: "jobs",
        startedBy: "ed",
        planDigest: outcome.plan?.fingerprint,
        step: 0,
      });
      recorded.push(row?.input);
    }
    expect(recorded).toEqual([{ items: 3 }, { items: 3 }]);
    // At once: no step of either run was taken before the ID came back.
    expect(site.steps).toEqual([]);

    // A door that keeps no runs can't start one: the run fails rather than running as a result.
    const noRuns = await site.list.run(
      {
        operation: STUB_EXPORT,
        input: { items: 3 },
        door: "site",
        caller: site.ed,
      },
      { activity: NO_ROWS, approval: SITE_RULES, site: LOCAL_SITE }
    );
    expect(noRuns).toMatchObject({ status: "failed", exitCode: 1 });
    expect(noRuns.job).toBeUndefined();

    // Nor can one that doesn't say what the person asked with: nothing could stop their run.
    const unbound = await site.list.run(
      {
        operation: STUB_EXPORT,
        input: { items: 3 },
        door: "site",
        caller: site.ed,
      },
      {
        activity: NO_ROWS,
        approval: SITE_RULES,
        site: LOCAL_SITE,
        runs: site.runs,
      }
    );
    expect(unbound).toMatchObject({ status: "failed", exitCode: 1 });
    expect(unbound.job).toBeUndefined();
    expect(await site.record.list({ limit: 10 })).toHaveLength(2);
  });

  it("reads a stub run part-way, cancels it, and reads it again, from the one row the record keeps", async () => {
    const site = await install(dialect);
    const job = await started(site, STUB_EXPORT, 5, site.ed);

    await site.passOf(job.id);
    const partWay = await run(site, "jobs.get", { id: job.id }, site.ed);
    expect(partWay).toMatchObject({
      status: "done",
      result: {
        id: job.id,
        state: "running",
        stage: "exporting",
        counts: [{ name: "items", done: 2, total: 5 }],
        progress: { stage: "exporting", done: 2, total: 5 },
      },
    });
    // The outcome's job is the run it read, for the doors that follow runs.
    expect(partWay.job).toEqual(partWay.result);
    // The same row, through the record's own API.
    const row = await site.record.get(job.id);
    expect(row).toMatchObject({
      state: "running",
      step: 2,
      counts: { items: { done: 2, total: 5 } },
    });
    expect((partWay.result as OperationJob).updatedAt).toBe(
      row?.updatedAt.toISOString()
    );

    const cancel = await run(site, "jobs.cancel", { id: job.id }, site.ed);
    // Asked between passes, handed to a pass that has not taken it up: no step is in flight, so
    // it stops now, and says what it had done.
    expect(cancel).toMatchObject({
      status: "done",
      result: {
        state: "cancelled",
        cancelRequested: false,
        counts: [{ name: "items", done: 2, total: 5 }],
      },
    });

    // The pass it was handed to then finds it over, and takes no step.
    const handedTo = passJobOf(row?.runnerId ?? null);
    if (handedTo === null) throw new Error("the run was handed to no pass");
    await site.runPass(handedTo);
    const after = await run(site, "jobs.get", { id: job.id }, site.ed);
    expect(after.result).toMatchObject({
      state: "cancelled",
      cancelRequested: false,
      counts: [{ name: "items", done: 2, total: 5 }],
    });
    expect((after.result as OperationJob).endedAt).not.toBeNull();
    // Two steps, and none after the cancel.
    expect(site.steps.map(step => step.position.at)).toEqual([0, 1]);

    // A cancelled run never goes on.
    const resumed = await run(site, "jobs.resume", { id: job.id }, site.ed);
    expect(resumed).toMatchObject({ status: "failed", exitCode: 1 });
    expect((await site.record.get(job.id))?.state).toBe("cancelled");
  });

  it("resumes a failed stub run where it left off, and reads its result in the operation's own shape", async () => {
    let failOnce = true;
    const site = await install(dialect, step => {
      if (step.position.at === 2 && failOnce) {
        failOnce = false;
        throw new Error("The export target was not ready.");
      }
    });
    const job = await started(site, STUB_EXPORT, 4, site.ed);
    await site.passOf(job.id);
    await site.passOf(job.id);
    const failed = await run(site, "jobs.get", { id: job.id }, site.ed);
    expect(failed.result).toMatchObject({
      state: "failed",
      counts: [{ name: "items", done: 2, total: 4 }],
      failure: { message: "The export target was not ready." },
    });

    // Through the site door: the record's own resume, a new pass queued for the jobs runner.
    const resumed = await run(
      site,
      "jobs.resume",
      { id: job.id },
      site.ed,
      "site"
    );
    expect(resumed).toMatchObject({
      status: "done",
      result: {
        state: "queued",
        counts: [{ name: "items", done: 2, total: 4 }],
      },
    });
    await site.passOf(job.id);
    const done = await run(site, "jobs.get", { id: job.id }, site.ed);
    expect(done.result).toMatchObject({
      state: "done",
      counts: [{ name: "items", done: 4, total: 4 }],
      result: { exported: 4 },
    });
    // From where it left off: the step that failed is taken again, the two before it are not.
    expect(site.steps.map(step => step.position.at)).toEqual([0, 1, 2, 2, 3]);
  });

  it("lets a person follow the runs of the operations they may run, and any run with manage-background-jobs", async () => {
    const site = await install(dialect);
    const exported = await started(site, STUB_EXPORT, 2, site.ada);
    site.clock.advance(1_000);
    const purged = await started(site, STUB_PURGE, 2, site.ada);

    // Ed may run the export, so he follows its run, though Ada started it.
    expect(
      await run(site, "jobs.get", { id: exported.id }, site.ed)
    ).toMatchObject({ status: "done", result: { id: exported.id } });

    // Not the purge's, whose permission he lacks: refused exactly as a run that does not exist.
    const notHis = await run(site, "jobs.get", { id: purged.id }, site.ed);
    const missing = await run(
      site,
      "jobs.get",
      { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
      site.ed
    );
    for (const outcome of [notHis, missing]) {
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("BACKGROUND_RUN_NOT_FOUND");
      expect(outcome.job).toBeUndefined();
    }
    expect((notHis.error as CliError).why).toBe(
      (missing.error as CliError).why
    );
    // Nor may he stop it: refused, and the run untouched.
    const cancel = await run(site, "jobs.cancel", { id: purged.id }, site.ed);
    expect(codeOf(cancel)).toBe("BACKGROUND_RUN_NOT_FOUND");
    expect((await site.record.get(purged.id))?.cancelRequestedAt).toBeNull();

    // His list holds only the runs he may follow; Ada's, with manage-background-jobs, holds both.
    const listed = async (caller: RunCaller) =>
      (
        (await run(site, "jobs.list", {}, caller)).result as {
          items: { id: string }[];
        }
      ).items.map(item => item.id);
    expect(await listed(site.ed)).toEqual([exported.id]);
    expect(await listed(site.ada)).toEqual([purged.id, exported.id]);

    // Carol may run neither, so she follows nothing: refused, naming manage-background-jobs.
    const carol = await run(site, "jobs.list", {}, site.carol);
    expect(carol).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(carol)).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect((carol.error as CliError).what).toContain("manage-background-jobs");
  });

  it("asks a run's kind who may steer it on top of who may follow it: a cancel by someone who is neither its starter nor a manager is refused", async () => {
    const site = await install(dialect);
    // Carol may follow every run, and may not update the posts.
    await giveRole(
      site.n,
      "carol",
      await role(site.n, "jobs-manager", [["manage", "background-jobs"]])
    );
    const steered = await site.record.start({
      kind: STEERED_KIND,
      input: {},
      startedBy: "ed",
      startedWith: { kind: "local-owner" },
      waitForApproval: true,
    });

    // She follows it, but the kind refuses her steering it: nothing changes.
    expect(
      await run(site, "jobs.get", { id: steered.id }, site.carol)
    ).toMatchObject({ status: "done", result: { id: steered.id } });
    for (const operation of ["jobs.cancel", "jobs.resume"]) {
      const refused = await run(
        site,
        operation,
        { id: steered.id },
        site.carol
      );
      expect(refused, operation).toMatchObject({
        status: "refused",
        exitCode: 2,
      });
      expect(codeOf(refused), operation).toBe("BACKGROUND_RUN_STEER_REFUSED");
    }
    const untouched = await site.record.get(steered.id);
    expect(untouched).toMatchObject({
      state: "waiting_for_approval",
      cancelRequestedAt: null,
    });

    // It only narrows: Ed started it, but may not follow it, so it is not there for him.
    expect(
      codeOf(await run(site, "jobs.cancel", { id: steered.id }, site.ed))
    ).toBe("BACKGROUND_RUN_NOT_FOUND");

    // A run of a kind that declares no check is steered by whoever follows it, as before.
    const plain = await started(site, STUB_EXPORT, 2, site.ada);
    expect(
      await run(site, "jobs.cancel", { id: plain.id }, site.carol)
    ).toMatchObject({ status: "done", result: { state: "cancelled" } });

    // Ada follows it and may update the posts: her cancel goes ahead.
    expect(
      await run(site, "jobs.cancel", { id: steered.id }, site.ada)
    ).toMatchObject({ status: "done", result: { state: "cancelled" } });
  });

  it("shows what a plugin's run made only to whoever its kind lets read it, though they follow every run", async () => {
    const site = await install(dialect);
    // Carol may follow every run, and may not update the posts.
    await giveRole(
      site.n,
      "carol",
      await role(site.n, "jobs-manager", [["manage", "background-jobs"]])
    );
    const done = async (answers: "holder" | "throws" | "yes") => {
      const { id } = await site.record.start({
        kind: READ_KIND,
        input: { answers },
        startedBy: "ed",
        startedWith: { kind: "local-owner" },
      });
      await site.passOf(id);
      return id;
    };
    const seenBy = async (
      caller: RunCaller,
      id: string,
      door: "local" | "site"
    ) => {
      const got = await run(site, "jobs.get", { id }, caller, door);
      expect(got).toMatchObject({ status: "done", result: { state: "done" } });
      const listing = await run(site, "jobs.list", {}, caller, door);
      return { got: got.result, listed: JSON.stringify(listing.result) };
    };

    const id = await done("holder");
    const carols = await seenBy(site.carol, id, "site");
    expect(carols.got).not.toHaveProperty("result");
    expect(carols.got).toMatchObject({ counts: [], progress: { done: 2 } });
    expect(carols.listed).toContain(id);
    expect(carols.listed).not.toContain("unread-letters");

    // Ada may update the posts, and Carol's own machine holds the site already (controls).
    for (const [caller, door] of [
      [site.ada, "site"],
      [site.carol, "local"],
    ] as const) {
      const seen = await seenBy(caller, id, door);
      expect(seen.got, door).toMatchObject({
        result: { found: "only an editor may read this" },
        counts: [{ name: "unread-letters" }],
      });
      expect(seen.listed, door).toContain("unread-letters");
    }

    // A check that throws, or answers anything but true, is a no: to Ada too.
    for (const answers of ["throws", "yes"] as const) {
      const other = await done(answers);
      const seen = await seenBy(site.ada, other, "site");
      expect(seen.got, answers).not.toHaveProperty("result");
      expect(seen.got, answers).toMatchObject({ counts: [] });
    }
  });

  it("refuses a steer where the kind's own check throws or answers anything but true", async () => {
    const site = await install(dialect);
    for (const answers of ["throws", "yes"] as const) {
      const steered = await site.record.start({
        kind: STEERED_KIND,
        input: { answers },
        // Ada herself: a check that answered plainly would let her.
        startedBy: "ada",
        startedWith: { kind: "local-owner" },
        waitForApproval: true,
      });
      expect(
        codeOf(await run(site, "jobs.cancel", { id: steered.id }, site.ada)),
        answers
      ).toBe("BACKGROUND_RUN_STEER_REFUSED");
      expect((await site.record.get(steered.id))?.cancelRequestedAt).toBeNull();
    }
  });

  it("lists runs newest first, a page at a time by its cursor, as items and meta", async () => {
    const site = await install(dialect);
    const ids: string[] = [];
    for (let made = 0; made < 3; made += 1) {
      ids.unshift((await started(site, STUB_EXPORT, 1, site.ada)).id);
      site.clock.advance(1_000);
    }
    const first = await run(site, "jobs.list", { limit: 2 }, site.ada);
    const firstResult = first.result as {
      items: { id: string }[];
      meta: { next: string | null; limit: number };
    };
    expect(firstResult.items.map(item => item.id)).toEqual(ids.slice(0, 2));
    expect(firstResult.meta).toMatchObject({ limit: 2, total: null });
    expect(firstResult.meta.next).not.toBeNull();
    // The outcome's page is the result's meta, for the doors that page.
    expect(first.page).toEqual(firstResult.meta);

    const second = await run(
      site,
      "jobs.list",
      { limit: 2, after: firstResult.meta.next },
      site.ada
    );
    const secondResult = second.result as {
      items: { id: string }[];
      meta: { next: string | null };
    };
    expect(secondResult.items.map(item => item.id)).toEqual(ids.slice(2));
    expect(secondResult.meta.next).toBeNull();

    const all = await run(site, "jobs.list", { all: true }, site.ada);
    expect(
      (all.result as { items: { id: string }[] }).items.map(item => item.id)
    ).toEqual(ids);

    // A cursor this list did not give is bad input, refused before anything is read.
    const bad = await run(
      site,
      "jobs.list",
      { after: "not-a-cursor" },
      site.ada
    );
    expect(bad).toMatchObject({ status: "invalid", exitCode: 1 });
  });
});
