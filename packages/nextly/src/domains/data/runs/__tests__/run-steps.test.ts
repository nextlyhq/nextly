/**
 * The step loop, against an in-memory store that keeps the repository's
 * fences (a save names the step and state it read) and a test clock.
 *
 * What the database adds (the step's writes and its position committing
 * together, and a fence the database itself refuses) is in the integration
 * suite; this pins the loop's decisions: when to take a step, when to stop,
 * and what each stop leaves behind.
 */
import { describe, expect, it, vi } from "vitest";

import type { DataRunState } from "../../../../schemas/data-runs/types";
import {
  defineRunKind,
  RunKindRegistry,
  type RunStepContext,
} from "../run-kinds";
import { runSteps, type RunsStore } from "../run-steps";
import type { DataRunRow, RunHolder, SavedStep } from "../runs-repository";

const START = Date.parse("2026-12-03T10:00:00.000Z");
const HOLD_MS = 10 * 60_000;
/** The holder every case runs as: attempt 1 of job runner-1. */
const ME: RunHolder = { runnerId: "runner-1", attempt: 1 };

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
    onBehalfOf: null,
    siteRole: null,
    backupId: null,
    runsIn: "jobs",
    runnerId: "runner-1",
    runnerAttempt: 1,
    heldUntil: new Date(START + HOLD_MS),
    cancelRequestedAt: null,
    noRunnerAt: null,
    error: null,
    result: null,
    queuedAt: new Date(START),
    startedAt: new Date(START),
    endedAt: null,
    updatedAt: new Date(START),
    ...overrides,
  };
}

/** An in-memory run record with the repository's fences and holds. */
function memoryStore(initial: DataRunRow) {
  let current: DataRunRow = { ...initial };
  const saved: SavedStep[] = [];
  const fenced = (step: number, states: readonly DataRunState[]) =>
    current.step === step && states.includes(current.state);
  const isHolder = (holder: RunHolder) =>
    current.runnerId === holder.runnerId &&
    current.runnerAttempt === holder.attempt;
  const held = (step: number, holder: RunHolder) =>
    fenced(step, ["running"]) && isHolder(holder);
  const lapsed = (now: Date) =>
    current.heldUntil !== null && current.heldUntil < now;
  const take = (holder: RunHolder, now: Date) => ({
    runnerId: holder.runnerId,
    runnerAttempt: holder.attempt,
    heldUntil: new Date(now.getTime() + HOLD_MS),
  });
  const store: RunsStore = {
    get: async () => ({ ...current }),
    start: async (run, holder, now) => {
      if (!fenced(run.step, ["queued"])) return false;
      if (current.cancelRequestedAt !== null) return false;
      if (current.runnerId !== null && !lapsed(now)) return false;
      current = {
        ...current,
        state: "running",
        ...take(holder, now),
        startedAt: run.startedAt ?? now,
      };
      return true;
    },
    retake: async (run, holder, now) => {
      if (!fenced(run.step, ["running"])) return false;
      if (current.runnerId !== holder.runnerId) return false;
      if ((current.runnerAttempt ?? 0) >= holder.attempt) return false;
      current = { ...current, ...take(holder, now) };
      return true;
    },
    holdToCancel: async (run, holder, now) => {
      if (!fenced(run.step, [run.state])) return false;
      if (current.cancelRequestedAt === null) return false;
      const noStepInFlight =
        run.state === "running"
          ? lapsed(now)
          : current.runnerId === null || lapsed(now);
      if (!noStepInFlight) return false;
      current = { ...current, ...take(holder, now) };
      return true;
    },
    commitStep: async (_id, fromStep, holder, step, write) => {
      if (!held(fromStep, holder)) return false;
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
      };
      return true;
    },
    markCancelled: async (_id, step, holder) => {
      const from: DataRunState[] = [
        "queued",
        "running",
        "paused",
        "waiting_for_approval",
      ];
      if (!fenced(step, from) || !isHolder(holder)) return false;
      current = { ...current, state: "cancelled" };
      return true;
    },
    markFailed: async (_id, step, holder, error) => {
      if (!held(step, holder)) return false;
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
      { runId: "run-1", holder: ME, deadline: null }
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
      { runId: "run-1", holder: ME, deadline, marginMs: 2_000 }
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
        runnerId: "runner-1",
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
        runnerId: "runner-1",
        deadline: new Date(START + 2_500),
        marginMs: 2_000,
      })
    ).toEqual({ outcome: "more", steps: 1 });
    expect(
      await runSteps(deps, {
        runId: "run-1",
        runnerId: "runner-1",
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
      { runId: "run-1", holder: ME, deadline: null }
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
      { runId: "run-1", holder: ME, deadline: null }
    );

    // Steps 0, 1 and the one the cancel arrived in (2) are kept; no fourth.
    expect(result).toEqual({ outcome: "cancelled", steps: 3 });
    expect(memory.read()).toMatchObject({
      state: "cancelled",
      step: 3,
      position: { i: 3 },
    });
    expect(effects.endEarly).toHaveBeenCalledTimes(1);
    expect(effects.endEarly).toHaveBeenCalledWith("run-1");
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
      { runId: "run-1", holder: ME, deadline: null }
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
        { runId: "run-1", holder: ME, deadline: null }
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
        { runId: "run-1", holder: ME, deadline: null }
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
      { runId: "run-1", holder: ME, deadline: null }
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
      { runId: "run-1", holder: ME, deadline: null }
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
          { runId: "run-1", holder: ME, deadline: null }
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
        { runId: "run-1", holder: ME, deadline: null }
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
      { runId: "run-1", holder: ME, deadline: null }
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
      { runId: "run-1", holder: ME, deadline: null }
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
      { runId: "run-1", holder: ME, deadline: null }
    );

    expect(result).toEqual({ outcome: "lost", steps: 0 });
    expect(during).not.toHaveBeenCalled();
    expect(memory.read()).toMatchObject({ state: "queued", runnerId: null });
  });
});
