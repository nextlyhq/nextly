/**
 * A carried run on its own, with `nextly_meta` and the activity writer stood
 * in for: what a go set aside keeps, what the go that ends the run folds in,
 * and that an end whose transaction never commits leaves the run as it was.
 *
 * What a job's and a release's run write against a database is held by
 * `job-and-release-runs.integration.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import {
  ActivityLogService,
  type LogActivityInput,
} from "../../../services/dashboard/activity-log-service";
import { MetaService } from "../../meta/services/meta-service";
import {
  finishSystemRun,
  openSystemRun,
  setAsideSystemRun,
  type SystemRun,
  type SystemRunTarget,
} from "../system-run";

const ID = "job-1";
const KEY = `activity.run.${ID}`;

/** `nextly_meta` as the run reads and writes it, in memory. */
let store: Map<string, unknown>;
/** The rows the activity writer was given. */
let rows: LogActivityInput[];

/** A database the run's own transaction is run on, in memory too. */
const target: SystemRunTarget = {
  adapter: {
    getCapabilities: () => ({ dialect: "postgresql" }),
    getDrizzle: () => ({}),
    transaction: async <T>(
      work: (tx: { getDrizzle: () => object }) => Promise<T>
    ): Promise<T> => work({ getDrizzle: () => ({}) }),
  } as unknown as SystemRunTarget["adapter"],
};

beforeEach(() => {
  store = new Map();
  rows = [];
  vi.spyOn(MetaService.prototype, "getEntry").mockImplementation(
    async (key: string) =>
      store.has(key)
        ? { present: true, value: structuredClone(store.get(key)) }
        : { present: false }
  );
  vi.spyOn(MetaService.prototype, "upsert").mockImplementation(
    async (key: string, value: unknown) => {
      store.set(key, structuredClone(value));
    }
  );
  vi.spyOn(MetaService.prototype, "delete").mockImplementation(
    async (key: string) => {
      store.delete(key);
    }
  );
  vi.spyOn(ActivityLogService.prototype, "logActivityInTx").mockImplementation(
    async (_db, input) => {
      rows.push(input);
    }
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  container.clear();
});

function open(): Promise<SystemRun> {
  return openSystemRun(
    { kind: "job", id: ID, title: "test:job", actor: { kind: "system" } },
    target,
    { marker: "carried" }
  );
}

/** What an earlier go kept, as a marker holds it. */
function kept(overrides: Record<string, unknown> = {}) {
  return {
    kind: "job",
    id: ID,
    title: "test:job",
    actor: { kind: "system" },
    startedAt: "2026-01-01T00:00:00.000Z",
    leaseUntil: "2026-01-02T00:00:00.000Z",
    counts: { created: { posts: 2 } },
    workedMs: 40_000,
    ...overrides,
  };
}

function facts(row: LogActivityInput | undefined): Record<string, unknown> {
  return (row?.metadata ?? {}) as Record<string, unknown>;
}

describe("a go set aside", () => {
  it("adds what it changed to what earlier goes kept, keeps the first go's start, sums the work and renews the lease", async () => {
    store.set(KEY, kept());
    const run = await open();
    run.count("created", "posts", 3);
    run.count("updated", "pages");

    await setAsideSystemRun(run);

    const marker = store.get(KEY) as ReturnType<typeof kept>;
    expect(marker.counts).toEqual({
      created: { posts: 5 },
      updated: { pages: 1 },
    });
    expect(marker.startedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(marker.workedMs).toBeGreaterThanOrEqual(40_000);
    expect(Date.parse(marker.leaseUntil)).toBeGreaterThan(
      Date.now() + 6 * 24 * 60 * 60 * 1000
    );
    expect(rows).toEqual([]);
  });

  it("renews what earlier goes kept when it changed nothing, and keeps nothing where nothing was kept", async () => {
    const quiet = await open();
    await setAsideSystemRun(quiet);
    expect(store.has(KEY)).toBe(false);

    store.set(KEY, kept());
    const again = await open();
    await setAsideSystemRun(again);
    const marker = store.get(KEY) as ReturnType<typeof kept>;
    expect(marker.counts).toEqual({ created: { posts: 2 } });
    expect(Date.parse(marker.leaseUntil)).toBeGreaterThan(Date.now());
  });
});

describe("the go that ends a carried run", () => {
  it("folds in what earlier goes kept, with their work, and removes it", async () => {
    store.set(KEY, kept());
    const run = await open();
    run.count("created", "posts", 3);

    await finishSystemRun(run, "finished");

    expect(store.has(KEY)).toBe(false);
    expect(rows).toHaveLength(1);
    expect(facts(rows[0])).toMatchObject({
      outcome: "finished",
      startedAt: "2026-01-01T00:00:00.000Z",
      counts: { created: 5 },
    });
    // The earlier goes' work and this go's, not the time since the first.
    const durationMs = Number(facts(rows[0]).durationMs);
    expect(durationMs).toBeGreaterThanOrEqual(40_000);
    expect(durationMs).toBeLessThan(60_000);
  });

  it("leaves the run as it stood when its end's transaction never commits, so setting it aside keeps its own counts", async () => {
    // A transaction that holds effects until its commit, which never comes.
    container.register("adapter", () => ({
      afterCommit: async () => undefined,
    }));
    store.set(KEY, kept());
    const run = await open();
    run.count("created", "posts", 3);

    await finishSystemRun(run, "finished", { tx: {} as never });
    expect(run.ended).toBe(true);
    // The rollback: the marker's delete and the row went back with it.
    store.set(KEY, kept());
    rows.length = 0;

    await setAsideSystemRun(run);

    // This go's 3 added to the kept 2, once: not the 5 it had folded in.
    expect((store.get(KEY) as ReturnType<typeof kept>).counts).toEqual({
      created: { posts: 5 },
    });
    expect(rows).toEqual([]);
  });

  it("stays ended once its end's transaction commits", async () => {
    const commits: (() => unknown)[] = [];
    container.register("adapter", () => ({
      afterCommit: async (effect: () => unknown) => {
        commits.push(effect);
      },
    }));
    const run = await open();
    run.count("created", "posts");

    await finishSystemRun(run, "finished", { tx: {} as never });
    for (const effect of commits.splice(0)) effect();
    await setAsideSystemRun(run);

    expect(store.has(KEY)).toBe(false);
    expect(rows).toHaveLength(1);
  });
});
