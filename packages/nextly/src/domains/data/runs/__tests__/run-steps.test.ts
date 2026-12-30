/**
 * The step loop, against an in-memory store that keeps the repository's
 * fences (a save names the step and state it read) and a test clock.
 *
 * What the database adds (the step's writes and its position committing
 * together, and a fence the database itself refuses) is in the integration
 * suite; this pins the loop's decisions: when to take a step, when to stop,
 * and what each stop leaves behind.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { describe, expect, it, vi } from "vitest";

import { apiKeyScopeFrom } from "../../../../auth/authenticated-scope";
import {
  currentRouteActor,
  effectiveCallerScope,
  runWithCallerScope,
  runWithRouteActor,
} from "../../../../auth/caller-scope";
import { createDataRunJob, passRunner } from "../data-run-job";
import { LONGEST_STEP_MS, RUN_HOLD_MS } from "../run-hold";
import type { RunAsRefusal, RunAsResolver } from "../run-as";
import type {
  RunCredential,
  RunStartedWith,
  RunStarter,
} from "../run-credential";
import {
  defineRunKind,
  RUN_RETRY_AT_MOST_MS,
  RunKindRegistry,
  type RunAsCaller,
  type RunJson,
  type RunStepContext,
  type RunStepOutcome,
} from "../run-kinds";
import { runSteps, type RunRunner, type RunsStore } from "../run-steps";
import type { DataRunRow, RunFence, SavedStep } from "../runs-repository";
import {
  STARTED_WITH_UNKNOWN_ERROR,
  STARTER_FELL_ERROR,
} from "../starter-fell";

const START = Date.parse("2026-12-03T10:00:00.000Z");

function clock() {
  let at = START;
  return {
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
  };
}

function row(overrides: Partial<DataRunRow> = {}): DataRunRow {
  return {
    id: "run-1",
    kind: "count",
    state: "running",
    stage: "counting",
    counts: { items: { done: 0, total: 5 } },
    position: { i: 0 },
    input: { total: 5 },
    step: 0,
    planDigest: null,
    startedBy: null,
    startedWith: null,
    onBehalfOf: null,
    siteRole: null,
    backupId: null,
    runsIn: "jobs",
    runnerId: "runner-1",
    heldUntil: new Date(START + RUN_HOLD_MS),
    cancelRequestedAt: null,
    error: null,
    result: null,
    queuedAt: new Date(START),
    startedAt: new Date(START),
    endedAt: null,
    updatedAt: new Date(START),
    ...overrides,
  };
}

const ON_KEY: RunCredential = { kind: "api-key", id: "key-1" };

/** What a run keeps of its start, on the key `key-1` unless told. */
const startedWith = (
  over: Partial<RunStartedWith> = {}
): RunStartedWith => ({
  credential: ON_KEY,
  needs: [],
  actsAs: false,
  ...over,
});

/** A runner that takes a run over from no one. */
const runner = (id: string): RunRunner => ({ id, mayTakeOver: () => false });

/**
 * The transaction a cancel's release is handed. The kinds here write nothing,
 * so nothing reads it; the integration suite shows the real one.
 */
const CANCEL_TX = {} as TransactionContext;

/** An in-memory run record with the repository's fences. */
function memoryStore(initial: DataRunRow) {
  let current: DataRunRow = { ...initial };
  const saved: SavedStep[] = [];
  const matches = (at: RunFence) =>
    current.step === at.step &&
    at.states.includes(current.state) &&
    (at.holder === undefined || current.runnerId === at.holder);
  const store: RunsStore = {
    get: async () => ({ ...current }),
    markRunning: async (run, runnerId, now) => {
      const at = { id: run.id, step: run.step, states: ["queued"] as const };
      if (!matches({ ...at, holder: run.runnerId })) return false;
      if (current.cancelRequestedAt !== null) return false;
      current = {
        ...current,
        state: "running",
        runnerId,
        startedAt: run.startedAt ?? now,
      };
      return true;
    },
    takeOver: async (run, runnerId) => {
      const at = {
        id: run.id,
        step: run.step,
        states: ["running"] as const,
        holder: run.runnerId,
      };
      if (!matches(at)) return false;
      current = { ...current, runnerId };
      return true;
    },
    commitStep: async (id, fromStep, runnerId, step, write) => {
      const at = { id, step: fromStep, states: ["running"] as const };
      if (!matches({ ...at, holder: runnerId })) return false;
      // The kinds here write nothing to the database; the transaction a
      // write runs in is the integration suite's to show.
      if (write !== undefined) throw new Error("no kind here writes");
      saved.push(step);
      current = {
        ...current,
        step: fromStep + 1,
        position: step.position,
        stage: step.stage,
        counts: step.counts,
        ...(step.finished === undefined
          ? {}
          : { state: "done", result: step.finished.result }),
        ...(step.paused === true
          ? { state: "paused", runnerId: null, heldUntil: null }
          : {}),
      };
      return true;
    },
    markCancelled: async (at, _now, release) => {
      if (!matches(at)) return false;
      await release(CANCEL_TX);
      current = { ...current, state: "cancelled" };
      return true;
    },
    markFailed: async (id, step, runnerId, error) => {
      if (!matches({ id, step, states: ["running"], holder: runnerId })) {
        return false;
      }
      current = { ...current, state: "failed", error };
      return true;
    },
  };
  return {
    store,
    saved,
    read: () => current,
    /** What another runner or a person does to the record meanwhile. */
    change: (patch: Partial<DataRunRow>) => {
      current = { ...current, ...patch };
    },
  };
}

/**
 * A kind that counts `i` up to `total`, one per step, each step costing
 * `costMs` on the test clock; `during` runs in the middle of a step.
 */
function countingKinds(
  time: ReturnType<typeof clock>,
  costMs: number,
  during?: (context: RunStepContext<{ total: number }, { i: number }>) => void
) {
  const kinds = new RunKindRegistry();
  kinds.register(
    defineRunKind<{ total: number }, { i: number }>({
      kind: "count",
      start: async input => ({
        position: { i: 0 },
        stage: "counting",
        counts: { items: { done: 0, total: input.total } },
      }),
      step: async context => {
        during?.(context);
        time.advance(costMs);
        const i = context.position.i + 1;
        return {
          position: { i },
          stage: "counting",
          counts: { items: { done: i, total: context.input.total } },
          ...(i === context.input.total
            ? { finished: { result: { counted: i } } }
            : {}),
        };
      },
    })
  );
  return kinds;
}

const heldEffects = () => ({ endEarly: vi.fn(async () => {}) });

describe("the job a run's passes are", () => {
  it("leaves the site's other jobs their share of a pass", () => {
    const job = createDataRunJob({
      db: () => {
        throw new Error("no pass is run here");
      },
      kinds: new RunKindRegistry(),
    });
    expect(job.sharesPass).toBe(true);
  });
});

describe("runSteps", () => {
  it("takes steps from the stored position until the run is done, saving each", async () => {
    const time = clock();
    const memory = memoryStore(row({ position: { i: 2 }, step: 2 }));

    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 100),
        heldEffects: heldEffects(),
        now: time.now,
      },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "done", steps: 3 });
    // Started at the stored 2, not at the kind's start: nothing redone.
    expect(memory.saved.map(step => step.position)).toEqual([
      { i: 3 },
      { i: 4 },
      { i: 5 },
    ]);
    expect(memory.read()).toMatchObject({
      state: "done",
      step: 5,
      result: { counted: 5 },
    });
  });

  it("stops before a step that would not end inside the pass, and says there is more", async () => {
    const time = clock();
    const memory = memoryStore(row({ input: { total: 100 } }));
    const deadline = new Date(START + 25_000);

    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 3_000),
        heldEffects: heldEffects(),
        now: time.now,
      },
      {
        runId: "run-1",
        runner: runner("runner-1"),
        deadline,
        marginMs: 2_000,
      }
    );

    // Steps start at 0, 3, ... 18 s; at 21 s only 2 s is left before the
    // margin, less than a 3 s step, so the pass ends there.
    expect(result).toEqual({ outcome: "more", steps: 7 });
    expect(time.now().getTime()).toBeLessThanOrEqual(
      deadline.getTime() - 2_000
    );
    expect(memory.read()).toMatchObject({
      state: "running",
      step: 7,
      position: { i: 7 },
    });
  });

  it("gives a step a deadline inside both its budget and the pass", async () => {
    const time = clock();
    const deadlines: number[] = [];
    const memory = memoryStore(row({ input: { total: 2 } }));

    await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 0, context =>
          deadlines.push(context.stepDeadline.getTime())
        ),
        heldEffects: heldEffects(),
        now: time.now,
      },
      {
        runId: "run-1",
        runner: runner("runner-1"),
        deadline: new Date(START + 4_000),
        marginMs: 1_000,
        stepBudgetMs: 10_000,
      }
    );

    // The pass ends before the step budget would, so the pass decides.
    expect(deadlines).toEqual([START + 3_000, START + 3_000]);
  });

  it("takes the first step of a pass with any time left, and none once the time is gone", async () => {
    const time = clock();
    const memory = memoryStore(row({ input: { total: 10 } }));
    const deps = {
      store: memory.store,
      kinds: countingKinds(time, 1_000),
      heldEffects: heldEffects(),
      now: time.now,
    };

    expect(
      await runSteps(deps, {
        runId: "run-1",
        runner: runner("runner-1"),
        deadline: new Date(START + 2_500),
        marginMs: 2_000,
      })
    ).toEqual({ outcome: "more", steps: 1 });
    expect(
      await runSteps(deps, {
        runId: "run-1",
        runner: runner("runner-1"),
        deadline: new Date(START),
        marginMs: 2_000,
      })
    ).toEqual({ outcome: "more", steps: 0 });
    expect(memory.read().step).toBe(1);
  });

  it("stops, saving nothing, when another runner saved a step from the same position", async () => {
    const time = clock();
    const memory = memoryStore(row());
    const kinds = countingKinds(time, 10, () => {
      // Another runner took this run's step 0 while this one was working.
      memory.change({ step: 1, position: { i: 1 } });
    });

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), now: time.now },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "lost", steps: 0 });
    expect(memory.saved).toEqual([]);
    expect(memory.read()).toMatchObject({
      step: 1,
      position: { i: 1 },
      state: "running",
    });
  });

  it("stops a run at the end of the step in flight when a cancel is asked during it", async () => {
    const time = clock();
    const memory = memoryStore(row({ input: { total: 10 } }));
    const effects = heldEffects();
    const kinds = countingKinds(time, 10, context => {
      if (context.step === 2) memory.change({ cancelRequestedAt: time.now() });
    });

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: effects, now: time.now },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    // Steps 0, 1 and the one the cancel arrived in (2) are kept; no fourth.
    expect(result).toEqual({ outcome: "cancelled", steps: 3 });
    expect(memory.read()).toMatchObject({
      state: "cancelled",
      step: 3,
      position: { i: 3 },
    });
    expect(effects.endEarly).toHaveBeenCalledTimes(1);
    expect(effects.endEarly).toHaveBeenCalledWith("run-1", CANCEL_TX);
  });

  it("cancels a queued run that was asked to stop without taking a step", async () => {
    const time = clock();
    const memory = memoryStore(
      row({
        state: "queued",
        startedAt: null,
        cancelRequestedAt: new Date(START),
      })
    );
    const effects = heldEffects();

    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 10),
        heldEffects: effects,
        now: time.now,
      },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "cancelled", steps: 0 });
    expect(memory.saved).toEqual([]);
    expect(memory.read().state).toBe("cancelled");
    expect(effects.endEarly).toHaveBeenCalledTimes(1);
  });

  it("starts a queued run before its first step, and leaves it to a runner that started it first", async () => {
    const time = clock();
    const queued = memoryStore(
      row({ state: "queued", startedAt: null, input: { total: 1 } })
    );

    expect(
      await runSteps(
        {
          store: queued.store,
          kinds: countingKinds(time, 10),
          heldEffects: heldEffects(),
          now: time.now,
        },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      )
    ).toEqual({ outcome: "done", steps: 1 });
    expect(queued.read().startedAt).toEqual(new Date(START));

    const taken = memoryStore(row({ state: "queued", startedAt: null }));
    const store: RunsStore = {
      ...taken.store,
      // Read as queued, but another runner starts it before this one can.
      markRunning: async () => false,
    };
    expect(
      await runSteps(
        {
          store,
          kinds: countingKinds(time, 10),
          heldEffects: heldEffects(),
          now: time.now,
        },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      )
    ).toEqual({ outcome: "lost", steps: 0 });
    expect(taken.saved).toEqual([]);
  });

  it("fails the run with the step's error, keeping the steps before it", async () => {
    const time = clock();
    const memory = memoryStore(row({ input: { total: 10 } }));
    const kinds = countingKinds(time, 10, context => {
      if (context.step === 2) throw new Error("the source went away");
    });

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), now: time.now },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "failed", steps: 2 });
    expect(memory.read()).toMatchObject({
      state: "failed",
      error: "the source went away",
      step: 2,
      position: { i: 2 },
    });
  });

  it("leaves a run that moved meanwhile as it is when a step then throws", async () => {
    const time = clock();
    const memory = memoryStore(row({ input: { total: 10 } }));
    // Another runner saves this step first, then this runner's step throws:
    // the run is not this runner's to fail any more.
    const kinds = countingKinds(time, 10, context => {
      if (context.step === 2) {
        memory.change({ step: 3, position: { i: 3 } });
        throw new Error("the source went away");
      }
    });

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), now: time.now },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "lost", steps: 2 });
    expect(memory.read()).toMatchObject({
      state: "running",
      error: null,
      step: 3,
    });
  });

  it("does nothing for a run that is paused, waiting, over or gone", async () => {
    const time = clock();
    for (const state of [
      "paused",
      "waiting_for_approval",
      "done",
      "cancelled",
      "failed",
    ] as const) {
      const memory = memoryStore(row({ state }));
      expect(
        await runSteps(
          {
            store: memory.store,
            kinds: countingKinds(time, 10),
            heldEffects: heldEffects(),
            now: time.now,
          },
          { runId: "run-1", runner: runner("runner-1"), deadline: null }
        )
      ).toEqual({ outcome: "idle", steps: 0 });
      expect(memory.saved).toEqual([]);
    }

    const gone: RunsStore = {
      ...memoryStore(row()).store,
      get: async () => null,
    };
    expect(
      await runSteps(
        {
          store: gone,
          kinds: countingKinds(time, 10),
          heldEffects: heldEffects(),
          now: time.now,
        },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      )
    ).toEqual({ outcome: "idle", steps: 0 });
  });

  it("takes no step of a run whose kind this instance does not know, leaving it as it was", async () => {
    const time = clock();
    const memory = memoryStore(
      row({ kind: "not-here", state: "queued", runnerId: null })
    );

    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 10),
        heldEffects: heldEffects(),
        now: time.now,
      },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "no_kind", steps: 0 });
    expect(memory.read()).toMatchObject({ state: "queued", runnerId: null });
  });

  it("leaves a running run another runner holds, taking none of its steps", async () => {
    const time = clock();
    const memory = memoryStore(row({ runnerId: "runner-2" }));
    const during = vi.fn();

    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 10, during),
        heldEffects: heldEffects(),
        now: time.now,
      },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "lost", steps: 0 });
    expect(during).not.toHaveBeenCalled();
    expect(memory.read()).toMatchObject({ step: 0, runnerId: "runner-2" });
  });

  it("does not start a queued run whose cancel was asked after it was read", async () => {
    const time = clock();
    const memory = memoryStore(
      row({ state: "queued", startedAt: null, runnerId: null })
    );
    const during = vi.fn();
    const store: RunsStore = {
      ...memory.store,
      // Read with no cancel; a person cancels before the runner starts it.
      get: async id => {
        const read = await memory.store.get(id);
        memory.change({ cancelRequestedAt: time.now() });
        return read;
      },
    };

    const result = await runSteps(
      {
        store,
        kinds: countingKinds(time, 10, during),
        heldEffects: heldEffects(),
        now: time.now,
      },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "lost", steps: 0 });
    expect(during).not.toHaveBeenCalled();
    expect(memory.read()).toMatchObject({ state: "queued", runnerId: null });
  });
  it("takes a running run over from an earlier attempt at its own pass before taking any step", async () => {
    const time = clock();
    // The job's first attempt went quiet holding the run; the jobs runner
    // started a second.
    const memory = memoryStore(
      row({ runnerId: "job-1#0.1", input: { total: 2 } })
    );
    const holders: Array<string | null> = [];
    const kinds = countingKinds(time, 10, () =>
      holders.push(memory.read().runnerId)
    );

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), now: time.now },
      {
        runId: "run-1",
        runner: passRunner("job-1", { generation: 0, attempt: 2 }),
        deadline: null,
      }
    );

    expect(result).toEqual({ outcome: "done", steps: 2 });
    // Held by the second attempt from before its first step.
    expect(holders).toEqual(["job-1#0.2", "job-1#0.2"]);
  });

  it("takes a run handed to its job up, and leaves one handed to another job", async () => {
    const time = clock();
    const handed = memoryStore(row({ runnerId: "job-2", input: { total: 1 } }));
    const deps = (store: RunsStore) => ({
      store,
      kinds: countingKinds(time, 10),
      heldEffects: heldEffects(),
      now: time.now,
    });

    // The pass the run was handed to.
    expect(
      await runSteps(deps(handed.store), {
        runId: "run-1",
        runner: passRunner("job-2", { generation: 0, attempt: 1 }),
        deadline: null,
      })
    ).toEqual({ outcome: "done", steps: 1 });

    // The pass before it, run again after it handed the run on.
    const again = memoryStore(row({ runnerId: "job-2" }));
    expect(
      await runSteps(deps(again.store), {
        runId: "run-1",
        runner: passRunner("job-1", { generation: 0, attempt: 2 }),
        deadline: null,
      })
    ).toEqual({ outcome: "lost", steps: 0 });
    expect(again.read()).toMatchObject({ runnerId: "job-2", step: 0 });
  });

  it("takes a run over from an execution of its own pass from before a Retry restarted the count", async () => {
    const time = clock();
    // The job ran out of attempts holding the run as its fifth; a person's
    // Retry started a new generation, and this is its attempt 1.
    const memory = memoryStore(
      row({ runnerId: "job-1#0.5", input: { total: 1 } })
    );

    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 10),
        heldEffects: heldEffects(),
        now: time.now,
      },
      {
        runId: "run-1",
        runner: passRunner("job-1", { generation: 1000, attempt: 1 }),
        deadline: null,
      }
    );

    expect(result).toEqual({ outcome: "done", steps: 1 });
    expect(memory.read().runnerId).toBe("job-1#1000.1");
  });

  it("leaves a run to a newer execution of its own pass, in its generation or after a Retry", async () => {
    const time = clock();
    const during = vi.fn();
    const leaves = async (
      holder: string,
      execution: { generation: number; attempt: number }
    ) => {
      const memory = memoryStore(row({ runnerId: holder }));
      const result = await runSteps(
        {
          store: memory.store,
          kinds: countingKinds(time, 10, during),
          heldEffects: heldEffects(),
          now: time.now,
        },
        {
          runId: "run-1",
          runner: passRunner("job-1", execution),
          deadline: null,
        }
      );
      return { result, holder: memory.read().runnerId };
    };

    // An attempt that went quiet before it read the run, while the attempt
    // that replaced it holds it.
    expect(await leaves("job-1#0.3", { generation: 0, attempt: 2 })).toEqual({
      result: { outcome: "lost", steps: 0 },
      holder: "job-1#0.3",
    });
    // Attempts from before a Retry: the same number as the Retry's own, and
    // a higher one.
    for (const attempt of [1, 2]) {
      expect(await leaves("job-1#1000.1", { generation: 0, attempt })).toEqual({
        result: { outcome: "lost", steps: 0 },
        holder: "job-1#1000.1",
      });
    }
    expect(during).not.toHaveBeenCalled();
  });

  it("takes a queued run handed to its job up, and leaves one handed to another job", async () => {
    const time = clock();
    const during = vi.fn();
    const deps = (store: RunsStore) => ({
      store,
      kinds: countingKinds(time, 10, during),
      heldEffects: heldEffects(),
      now: time.now,
    });
    const queued = () =>
      memoryStore(
        row({
          state: "queued",
          startedAt: null,
          runnerId: "job-2",
          input: { total: 1 },
        })
      );

    // A pass of another job, run again after it handed the run on.
    const other = queued();
    expect(
      await runSteps(deps(other.store), {
        runId: "run-1",
        runner: passRunner("job-1", { generation: 0, attempt: 2 }),
        deadline: null,
      })
    ).toEqual({ outcome: "lost", steps: 0 });
    expect(during).not.toHaveBeenCalled();
    expect(other.read()).toMatchObject({ state: "queued", runnerId: "job-2" });

    // The pass it was handed to.
    const handed = queued();
    expect(
      await runSteps(deps(handed.store), {
        runId: "run-1",
        runner: passRunner("job-2", { generation: 0, attempt: 1 }),
        deadline: null,
      })
    ).toEqual({ outcome: "done", steps: 1 });
  });

  it("sees a cancel recorded while it took the run over, before any step", async () => {
    const time = clock();
    const memory = memoryStore(row({ runnerId: "job-1#0.1" }));
    const during = vi.fn();
    const store: RunsStore = {
      ...memory.store,
      takeOver: async (run, runnerId, now) => {
        const taken = await memory.store.takeOver(run, runnerId, now);
        // A person cancels just as the run changes hands.
        memory.change({ cancelRequestedAt: time.now() });
        return taken;
      },
    };

    const result = await runSteps(
      {
        store,
        kinds: countingKinds(time, 10, during),
        heldEffects: heldEffects(),
        now: time.now,
      },
      {
        runId: "run-1",
        runner: passRunner("job-1", { generation: 0, attempt: 2 }),
        deadline: null,
      }
    );

    expect(result).toEqual({ outcome: "cancelled", steps: 0 });
    expect(during).not.toHaveBeenCalled();
  });

  it("settles what the caller has in flight after a step, before reading the run for the next", async () => {
    const time = clock();
    const memory = memoryStore(row({ input: { total: 5 } }));
    const during = vi.fn();

    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 10, during),
        heldEffects: heldEffects(),
        now: time.now,
      },
      {
        runId: "run-1",
        runner: runner("runner-1"),
        deadline: null,
        // A stop the caller asked for lands only as it is awaited.
        beforeNextStep: async () => {
          memory.change({ cancelRequestedAt: time.now() });
        },
      }
    );

    expect(result).toEqual({ outcome: "cancelled", steps: 1 });
    expect(during).toHaveBeenCalledTimes(1);
  });

  it("stops at once when another attempt takes the run over between two steps", async () => {
    const time = clock();
    const memory = memoryStore(row({ input: { total: 5 } }));
    const during = vi.fn();
    let reads = 0;
    const store: RunsStore = {
      ...memory.store,
      get: async id => {
        // After the first saved step, a later attempt takes the run over.
        reads += 1;
        if (reads === 2) memory.change({ runnerId: "runner-2" });
        return memory.store.get(id);
      },
    };

    const result = await runSteps(
      {
        store,
        kinds: countingKinds(time, 10, during),
        heldEffects: heldEffects(),
        now: time.now,
      },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    // One step saved, and no second one started for a run no longer held.
    expect(result).toEqual({ outcome: "lost", steps: 1 });
    expect(during).toHaveBeenCalledTimes(1);
  });

  it("stops a run asked to stop whose kind this instance does not know", async () => {
    const time = clock();
    const queued = memoryStore(
      row({
        kind: "not-here",
        state: "queued",
        runnerId: null,
        cancelRequestedAt: new Date(START),
      })
    );
    const effects = heldEffects();
    const deps = (store: RunsStore) => ({
      store,
      kinds: countingKinds(time, 10),
      heldEffects: effects,
      now: time.now,
    });

    expect(
      await runSteps(deps(queued.store), {
        runId: "run-1",
        runner: passRunner("job-1", { generation: 0, attempt: 1 }),
        deadline: null,
      })
    ).toEqual({ outcome: "cancelled", steps: 0 });
    expect(queued.read().state).toBe("cancelled");

    // Running, handed to this pass, when its kind went away.
    const running = memoryStore(
      row({
        kind: "not-here",
        runnerId: "job-2",
        cancelRequestedAt: new Date(START),
      })
    );
    expect(
      await runSteps(deps(running.store), {
        runId: "run-1",
        runner: passRunner("job-2", { generation: 0, attempt: 1 }),
        deadline: null,
      })
    ).toEqual({ outcome: "cancelled", steps: 0 });
    expect(running.read().state).toBe("cancelled");
    expect(effects.endEarly).toHaveBeenCalledTimes(2);
  });

  it("gives no step more than the longest a step may take, whatever the caller asks", async () => {
    const time = clock();
    const deadlines: number[] = [];
    const memory = memoryStore(row({ input: { total: 1 } }));

    await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 0, context =>
          deadlines.push(context.stepDeadline.getTime())
        ),
        heldEffects: heldEffects(),
        now: time.now,
      },
      {
        runId: "run-1",
        runner: runner("runner-1"),
        deadline: null,
        stepBudgetMs: 20 * 60_000,
      }
    );

    expect(deadlines).toEqual([START + LONGEST_STEP_MS]);
  });

  it("hands each step the runner taking it", async () => {
    const time = clock();
    const runners: string[] = [];
    const memory = memoryStore(row({ input: { total: 1 } }));

    await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, 0, context =>
          runners.push(context.runnerId)
        ),
        heldEffects: heldEffects(),
        now: time.now,
      },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(runners).toEqual(["runner-1"]);
  });
});

/** A kind whose one step answers `outcome`, recording each context it was handed. */
function kindAnswering(
  outcome: (
    context: RunStepContext<RunJson, { i: number }>
  ) => Partial<RunStepOutcome<{ i: number }>>,
  extra: { runAs?: { permissions: string[] } } = {}
) {
  const seen: Array<RunStepContext<RunJson, { i: number }>> = [];
  const kinds = new RunKindRegistry();
  kinds.register(
    defineRunKind<RunJson, { i: number }>({
      kind: "count",
      ...extra,
      start: async () => ({ position: { i: 0 }, stage: "s", counts: {} }),
      step: async context => {
        seen.push(context);
        return {
          position: { i: context.position.i + 1 },
          stage: "working",
          counts: { items: { done: context.position.i + 1, total: null } },
          ...outcome(context),
        };
      },
    })
  );
  return { kinds, seen };
}

describe("runSteps, when a step pauses or puts off its run", () => {
  it("pauses the run once the step is saved, its reason kept as the stage, and takes no further step", async () => {
    const time = clock();
    const memory = memoryStore(row({ position: { i: 0 } }));
    const { kinds, seen } = kindAnswering(() => ({
      pause: {
        reason: {
          code: "budget_used_up",
          text: "The site's budget is used up until 1 January.",
        },
      },
    }));

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), now: time.now },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "paused", steps: 1 });
    expect(seen).toHaveLength(1);
    expect(memory.read()).toMatchObject({
      state: "paused",
      step: 1,
      position: { i: 1 },
      stage: "budget_used_up: The site's budget is used up until 1 January.",
      runnerId: null,
    });
  });

  it("fails the run, saving nothing, when a pause reason is not a short code and one line of text", async () => {
    for (const reason of [
      { code: "Budget Used Up", text: "Plain words." },
      {
        code: "budget",
        text: "Error: boom\n    at Object.<anonymous> (x.js:1)",
      },
      { code: "budget", text: "x".repeat(201) },
      // What breaks a line or starts a terminal's own sequence, one of each.
      ...["\u0000", "\u001b", "\u007f", "\u0085", "\u009b"].map(control => ({
        code: "budget",
        text: `Used${control}up.`,
      })),
      { code: "budget", text: "Used up.\u2028And more." },
      { code: "budget", text: "Used up.\u2029And more." },
      { code: "budget", text: "  " },
      {
        code: "provider",
        text: "Refused for AKIAIOSFODNN7EXAMPLE.",
      },
    ]) {
      const memory = memoryStore(row({ position: { i: 0 } }));
      const { kinds } = kindAnswering(() => ({ pause: { reason } }));
      const result = await runSteps(
        { store: memory.store, kinds, heldEffects: heldEffects() },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      );
      expect(result.outcome, reason.code).toBe("failed");
      expect(memory.read(), reason.code).toMatchObject({
        state: "failed",
        step: 0,
      });
      expect(memory.saved, reason.code).toEqual([]);
    }
  });

  it("refuses a step that asks to finish and to pause or wait at once", async () => {
    for (const both of [
      {
        finished: { result: {} },
        pause: { reason: { code: "x", text: "Why." } },
      },
      { finished: { result: {} }, retryAt: new Date(START + 1_000) },
      {
        pause: { reason: { code: "x", text: "Why." } },
        retryAt: new Date(START + 1_000),
      },
    ]) {
      const memory = memoryStore(row({ position: { i: 0 } }));
      const { kinds } = kindAnswering(() => both);
      const result = await runSteps(
        { store: memory.store, kinds, heldEffects: heldEffects() },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      );
      expect(result.outcome).toBe("failed");
      expect(memory.saved).toEqual([]);
    }
  });

  it("saves the step and puts the next pass off, never more than a day ahead and never into the past", async () => {
    const cases = [
      { asked: START + 30_000, due: START + 30_000 },
      {
        asked: START + 3 * RUN_RETRY_AT_MOST_MS,
        due: START + RUN_RETRY_AT_MOST_MS,
      },
      { asked: START - 60_000, due: START },
    ];
    for (const { asked, due } of cases) {
      const time = clock();
      const memory = memoryStore(row({ position: { i: 0 } }));
      const { kinds, seen } = kindAnswering(() => ({
        retryAt: new Date(asked),
      }));
      const result = await runSteps(
        {
          store: memory.store,
          kinds,
          heldEffects: heldEffects(),
          now: time.now,
        },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      );
      expect(result).toEqual({
        outcome: "later",
        steps: 1,
        retryAt: new Date(due),
      });
      // One step, saved, and the run still the runner's to hand on.
      expect(seen).toHaveLength(1);
      expect(memory.read()).toMatchObject({
        state: "running",
        step: 1,
        position: { i: 1 },
      });
    }
  });

  it("stops the run at once when a cancel was asked during a step that paused it or put it off", async () => {
    for (const waits of [
      { pause: { reason: { code: "x", text: "Why." } } },
      { retryAt: new Date(START + 60 * 60_000) },
    ]) {
      const memory = memoryStore(row({ position: { i: 0 } }));
      const effects = heldEffects();
      const { kinds } = kindAnswering(() => {
        memory.change({ cancelRequestedAt: new Date(START) });
        return waits;
      });
      const result = await runSteps(
        { store: memory.store, kinds, heldEffects: effects },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      );
      expect(result).toEqual({ outcome: "cancelled", steps: 1 });
      // The step is kept, and the run ends with it.
      expect(memory.read()).toMatchObject({ state: "cancelled", step: 1 });
      expect(effects.endEarly).toHaveBeenCalledTimes(1);
    }
  });

  it("queues the next pass in the step's own save, after its writes, and stops a run handed on when a cancel was asked", async () => {
    for (const cancelled of [false, true]) {
      const memory = memoryStore(row({ position: { i: 0 } }));
      const order: string[] = [];
      const { kinds } = kindAnswering(() => {
        if (cancelled) memory.change({ cancelRequestedAt: new Date(START) });
        return {
          retryAt: new Date(START + 60_000),
          write: async () => void order.push("the step's writes"),
        };
      });
      const store: RunsStore = {
        ...memory.store,
        commitStep: async (id, step, by, saved, write, now) => {
          const kept = await memory.store.commitStep(
            id,
            step,
            by,
            saved,
            undefined,
            now
          );
          await write?.({} as TransactionContext);
          return kept;
        },
      };
      const result = await runSteps(
        {
          store,
          kinds,
          heldEffects: heldEffects(),
          now: clock().now,
          passLater: async (_tx, id, dueAt) => {
            order.push(`${id} at +${dueAt.getTime() - START}`);
            memory.change({ runnerId: "job-2" });
            return "job-2";
          },
        },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      );
      expect(order).toEqual(["the step's writes", "run-1 at +60000"]);
      expect(result.outcome).toBe(cancelled ? "cancelled" : "later");
      expect(memory.read()).toMatchObject({
        state: cancelled ? "cancelled" : "running",
        step: 1,
        runnerId: "job-2",
      });
    }
  });

  it("fails the run on a retryAt that is not a time", async () => {
    const memory = memoryStore(row({ position: { i: 0 } }));
    const { kinds } = kindAnswering(() => ({
      retryAt: new Date(Number.NaN),
    }));
    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects() },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );
    expect(result.outcome).toBe("failed");
    expect(memory.saved).toEqual([]);
  });
});

describe("runSteps, for a kind that runs as its starter", () => {
  const CALLER: RunAsCaller = {
    user: { id: "u1", roles: ["editor"] },
    apiKeyId: "key-1",
  };

  const KEYS_ACTOR = { type: "apiKey", id: "key-1" } as const;

  /** A resolver that answers `stands`, and records what it was asked. */
  function resolver(stands: boolean) {
    const asked: RunStarter[] = [];
    const runAs: RunAsResolver = {
      resolve: async starter => {
        asked.push(starter);
        return stands
          ? { stands: true, caller: CALLER, actor: KEYS_ACTOR }
          : { stands: false, cause: "account-inactive" };
      },
    };
    return { runAs, asked };
  }

  const started = () =>
    row({
      position: { i: 0 },
      startedBy: "u1",
      startedWith: startedWith({ actsAs: true }),
      input: { total: 1 },
    });

  /** A run its person started for a kind that acts as nobody. */
  const nobodys = () => row({ ...started(), startedWith: startedWith() });

  it("hands each step the starter rebuilt from the run's record, and the run's input as it was given", async () => {
    const memory = memoryStore(started());
    const { runAs, asked } = resolver(true);
    const { kinds, seen } = kindAnswering(
      () => ({ finished: { result: {} } }),
      { runAs: { permissions: ["read-posts"] } }
    );

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), runAs },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result.outcome).toBe("done");
    expect(asked).toEqual([{ startedBy: "u1", credential: ON_KEY }]);
    expect(seen[0].runAs).toBe(CALLER);
    expect(seen[0].input).toEqual({ total: 1 });
  });

  it("fails the run before the step, doing no work, once the starter no longer stands", async () => {
    const memory = memoryStore(started());
    const { runAs } = resolver(false);
    const { kinds, seen } = kindAnswering(() => ({}), {
      runAs: { permissions: ["read-posts"] },
    });

    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), runAs },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );

    expect(result).toEqual({ outcome: "failed", steps: 0 });
    expect(seen).toEqual([]);
    expect(memory.saved).toEqual([]);
    expect(memory.read()).toMatchObject({
      state: "failed",
      step: 0,
      error: STARTER_FELL_ERROR,
    });
  });

  it("asks about the session the run was started on where it was no key", async () => {
    const credential: RunCredential = { kind: "session", sessionEpoch: 2 };
    const memory = memoryStore(
      row({
        position: { i: 0 },
        startedBy: "u1",
        startedWith: startedWith({ credential, actsAs: true }),
      })
    );
    const { runAs, asked } = resolver(true);
    const { kinds } = kindAnswering(() => ({ finished: { result: {} } }), {
      runAs: { permissions: ["read-posts"] },
    });
    await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), runAs },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );
    expect(asked).toEqual([{ startedBy: "u1", credential }]);
  });

  it("never runs such a step with nothing to judge the starter, or for a run that keeps none to act as", async () => {
    for (const [what, initial, runAs] of [
      ["no resolver", started(), undefined],
      [
        "no starter",
        row({ ...started(), startedBy: null }),
        resolver(true).runAs,
      ],
      [
        // Started before its kind ran as its starter: nobody judged them
        // for what its steps do now.
        "a starter it was not started to act as",
        nobodys(),
        resolver(true).runAs,
      ],
    ] as const) {
      const memory = memoryStore(initial);
      const { kinds, seen } = kindAnswering(() => ({}), {
        runAs: { permissions: ["read-posts"] },
      });
      const result = await runSteps(
        {
          store: memory.store,
          kinds,
          heldEffects: heldEffects(),
          ...(runAs === undefined ? {} : { runAs }),
        },
        { runId: "run-1", runner: runner("runner-1"), deadline: null }
      );
      expect(result.outcome, what).toBe("failed");
      expect(seen, what).toEqual([]);
      expect(memory.read().error, what).toBe(STARTER_FELL_ERROR);
    }
  });

  it("stops a run started to act as somebody once its kind runs as nobody, asking nothing", async () => {
    const memory = memoryStore(started());
    const { runAs, asked } = resolver(true);
    const { kinds, seen } = kindAnswering(() => ({}));
    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), runAs },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );
    expect(result.outcome).toBe("failed");
    expect(asked).toEqual([]);
    expect(seen).toEqual([]);
    expect(memory.read().error).toBe(STARTER_FELL_ERROR);
  });

  /** What a call that names only a person is judged by, in the step's code and in its writes. */
  async function scopesInStep(
    caller: RunAsCaller | undefined,
    pinned: ReturnType<typeof apiKeyScopeFrom>
  ) {
    const memory = memoryStore(caller === undefined ? nobodys() : started());
    const scopes: unknown[] = [];
    const ask = (id: string) =>
      scopes.push(effectiveCallerScope(undefined, id));
    const { kinds } = kindAnswering(
      () => {
        ask("u1");
        return {
          finished: { result: {} },
          write: () => Promise.resolve(void ask("u1")),
        };
      },
      caller === undefined ? {} : { runAs: { permissions: ["read-posts"] } }
    );
    const store: RunsStore = {
      ...memory.store,
      commitStep: async (id, step, by, saved, write, now) => {
        await write?.({} as never);
        return memory.store.commitStep(id, step, by, saved, undefined, now);
      },
    };
    const result = await runWithCallerScope(
      pinned,
      () =>
        runSteps(
          {
            store,
            kinds,
            heldEffects: heldEffects(),
            runAs: {
              resolve: async () => ({
                stands: true,
                // A kind that runs as nobody is judged all the same, and
                // acts as nobody.
                caller: caller ?? CALLER,
                actor: KEYS_ACTOR,
              }),
            },
          },
          { runId: "run-1", runner: runner("runner-1"), deadline: null }
        ),
      "somebody-else"
    );
    expect(result.outcome).toBe("done");
    return scopes;
  }

  it("holds what a step calls to its starter's key, and to no key of the request that drives it", async () => {
    const key = (id: string) =>
      apiKeyScopeFrom({
        grants: [{ slug: "read-posts", action: "read", resource: "posts" }],
        roles: [],
        apiKeyId: id,
      });
    const own = key("key-1");
    const requests = key("key-of-the-request");

    const onKey = { user: { id: "u1" }, authenticatedScope: own };
    expect(await scopesInStep(onKey, requests)).toEqual([own, own]);
    // By the very scope, which alone still names its key.
    expect((await scopesInStep(onKey, requests))[0]).toBe(own);
    const asPerson = { user: { id: "u1" } };
    expect(await scopesInStep(asPerson, requests)).toEqual([
      undefined,
      undefined,
    ]);
    expect(await scopesInStep(undefined, requests)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("records what a step writes under its starter, and under nobody of the request that drives it", async () => {
    const actors: unknown[] = [];
    const note = () => actors.push(currentRouteActor());
    const taken = async (asStarter: boolean) => {
      actors.length = 0;
      const memory = memoryStore(asStarter ? started() : nobodys());
      const { kinds } = kindAnswering(
        () => {
          note();
          return { finished: { result: {} } };
        },
        asStarter ? { runAs: { permissions: ["read-posts"] } } : {}
      );
      const store: RunsStore = {
        ...memory.store,
        commitStep: (...args) => {
          note();
          return memory.store.commitStep(...args);
        },
      };
      await runWithRouteActor(
        { userId: "driver", actor: { type: "user", id: "driver" } },
        () =>
          runSteps(
            {
              store,
              kinds,
              heldEffects: heldEffects(),
              runAs: resolver(true).runAs,
            },
            { runId: "run-1", runner: runner("runner-1"), deadline: null }
          )
      );
      return [...actors];
    };

    const starter = { userId: CALLER.user.id, actor: KEYS_ACTOR };
    expect(await taken(true)).toEqual([starter, starter]);
    expect(await taken(false)).toEqual([undefined, undefined]);
  });
});

describe("runSteps, for a run a person started, whatever its kind", () => {
  /**
   * A judge that answers `answers` in turn, the last one from then on: that
   * they stand, why they don't, or the error that leaves it unanswered.
   */
  function judge(...answers: Array<"stands" | RunAsRefusal | Error>) {
    const asked: Array<{
      starter: RunStarter;
      permissions: readonly string[];
      samePass: boolean;
    }> = [];
    const runAs: RunAsResolver = {
      resolve: async (starter, needs, options) => {
        const answer = answers[Math.min(asked.length, answers.length - 1)];
        asked.push({
          starter,
          permissions: needs.permissions,
          samePass: options?.samePass === true,
        });
        if (answer instanceof Error) throw answer;
        return answer === "stands"
          ? {
              stands: true,
              caller: { user: { id: "u1", roles: [] } },
              actor: { type: "user", id: "u1" },
            }
          : { stands: false, cause: answer };
      },
    };
    return { runAs, asked };
  }

  const persons = (over: Partial<DataRunRow> = {}) =>
    row({
      startedBy: "u1",
      startedWith: startedWith({
        credential: { kind: "agent-pass", id: "pass-1" },
        needs: ["update-posts"],
      }),
      ...over,
    });

  /** One pass over `memory`'s run, of a counting kind whose steps cost `costMs`. */
  async function pass(
    memory: ReturnType<typeof memoryStore>,
    runAs: RunAsResolver | undefined,
    { costMs = 100, deadline = null as Date | null } = {}
  ) {
    const time = clock();
    const fell: unknown[] = [];
    const unchecked: unknown[] = [];
    const taken: number[] = [];
    const result = await runSteps(
      {
        store: memory.store,
        kinds: countingKinds(time, costMs, ({ position }) =>
          taken.push(position.i)
        ),
        heldEffects: heldEffects(),
        now: time.now,
        onStarterFell: async (run, cause) => void fell.push([run.id, cause]),
        onStarterUnchecked: (_run, error) => void unchecked.push(error),
        ...(runAs === undefined ? {} : { runAs }),
      },
      { runId: "run-1", runner: runner("runner-1"), deadline }
    );
    return { result, taken, fell, unchecked };
  }

  it("asks once a pass, however many steps it takes, for the credential and the right the run was started with", async () => {
    const { runAs, asked } = judge("stands");
    const { result, taken } = await pass(memoryStore(persons()), runAs);
    expect(result).toEqual({ outcome: "done", steps: 5 });
    expect(taken).toHaveLength(5);
    expect(asked).toEqual([
      {
        starter: {
          startedBy: "u1",
          credential: { kind: "agent-pass", id: "pass-1" },
        },
        permissions: ["update-posts"],
        samePass: false,
      },
    ]);
  });

  it("asks again in a pass that goes on past a minute, and stops there once they no longer stand", async () => {
    const { runAs, asked } = judge("stands", "credential-revoked");
    const memory = memoryStore(persons());
    // Steps at 0, 25 and 50 seconds; by the fourth the answer is 75 old.
    const { result, taken } = await pass(memory, runAs, { costMs: 25_000 });
    expect(result).toEqual({ outcome: "failed", steps: 3 });
    expect(taken).toEqual([0, 1, 2]);
    expect(asked.map(each => each.samePass)).toEqual([false, false]);
    // What it had done is kept.
    expect(memory.read()).toMatchObject({ state: "failed", step: 3 });
  });

  it("asks before every step of a kind that runs as its starter, saying it is the same pass", async () => {
    const memory = memoryStore(
      persons({
        position: { i: 0 },
        startedWith: startedWith({ actsAs: true, needs: ["update-posts"] }),
      })
    );
    const { runAs, asked } = judge("stands", "stands", "missing-permission");
    const { kinds, seen } = kindAnswering(() => ({}), {
      runAs: { permissions: ["read-posts", "update-posts"] },
    });
    const result = await runSteps(
      { store: memory.store, kinds, heldEffects: heldEffects(), runAs },
      { runId: "run-1", runner: runner("runner-1"), deadline: null }
    );
    expect(result).toEqual({ outcome: "failed", steps: 2 });
    expect(seen).toHaveLength(2);
    expect(asked.map(each => each.samePass)).toEqual([false, true, true]);
    // The run's own needs and its kind's, each once.
    expect(asked[0].permissions).toEqual(["update-posts", "read-posts"]);
  });

  it("fails the run before any step once they no longer stand, and tells why apart from the run", async () => {
    const memory = memoryStore(persons());
    const { runAs } = judge("credential-revoked");
    const { result, taken, fell } = await pass(memory, runAs);
    expect(result).toEqual({ outcome: "failed", steps: 0 });
    expect(taken).toEqual([]);
    expect(memory.read()).toMatchObject({
      state: "failed",
      step: 0,
      error: STARTER_FELL_ERROR,
    });
    expect(fell).toEqual([["run-1", "credential-revoked"]]);
  });

  it("takes no step where it can't be told, leaves the run as it was, and goes on once it can", async () => {
    const memory = memoryStore(persons());
    const busy = new Error("the database is busy");
    const { runAs } = judge(busy, "stands");
    const before = memory.read();
    const first = await pass(memory, runAs);
    expect(first.result).toEqual({ outcome: "unchecked", steps: 0 });
    expect(first.taken).toEqual([]);
    expect(first.unchecked).toEqual([busy]);
    expect(first.fell).toEqual([]);
    expect(memory.read()).toEqual(before);

    const next = await pass(memory, runAs);
    expect(next.result).toEqual({ outcome: "done", steps: 5 });
  });

  it("stops a run recorded without what it was started with, in words of its own, and never asks about the person alone", async () => {
    for (const recorded of [null, { credential: { kind: "agent-pass" } }]) {
      const memory = memoryStore(persons({ startedWith: recorded }));
      const { runAs, asked } = judge("stands");
      const { result, taken, fell } = await pass(memory, runAs);
      expect(result).toEqual({ outcome: "failed", steps: 0 });
      expect(taken).toEqual([]);
      expect(asked).toEqual([]);
      expect(memory.read().error).toBe(STARTED_WITH_UNKNOWN_ERROR);
      expect(fell).toEqual([["run-1", "started-with-unknown"]]);
    }
  });

  it("takes no step of such a run with nothing to judge it by, and every step of a run nobody started (control)", async () => {
    const memory = memoryStore(persons());
    expect((await pass(memory, undefined)).result.outcome).toBe("failed");

    const { runAs, asked } = judge("account-gone");
    const { result } = await pass(memoryStore(row()), runAs);
    expect(result).toEqual({ outcome: "done", steps: 5 });
    expect(asked).toEqual([]);
  });

  it("leaves a run another runner took over while it was judged to that runner", async () => {
    const memory = memoryStore(persons());
    const runAs: RunAsResolver = {
      resolve: async () => {
        memory.change({ runnerId: "runner-2" });
        return { stands: false, cause: "credential-revoked" };
      },
    };
    const { result, fell } = await pass(memory, runAs);
    expect(result).toEqual({ outcome: "lost", steps: 0 });
    expect(memory.read().state).toBe("running");
    expect(fell).toEqual([]);
  });

  it("stops a run a person asked to stop before asking anything", async () => {
    const memory = memoryStore(
      persons({ cancelRequestedAt: new Date(START) })
    );
    const { runAs, asked } = judge(new Error("the database is busy"));
    const { result } = await pass(memory, runAs);
    expect(result.outcome).toBe("cancelled");
    expect(asked).toEqual([]);
  });
});
