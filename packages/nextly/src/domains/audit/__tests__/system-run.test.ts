/**
 * The run context on its own, with no database: which run a write is counted
 * into, that a run is only its own flow's, that an ended run counts nothing,
 * and the one row a system write outside any run gets per place per start.
 *
 * What a run writes, and when, is held by `system-runs.integration.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { MetaService } from "../../meta/services/meta-service";
import { failureCode } from "../failure-code";
import {
  currentSystemRun,
  finishSystemRun,
  forgetRecordedSystemWrites,
  openSystemRun,
  recordSystemWriteOnce,
  runInSystemRun,
  type SystemRun,
  type SystemRunTarget,
} from "../system-run";

/**
 * A target no statement may reach: a run with no marker that records
 * nothing never touches its database, and a test that made it would fail
 * here rather than pass on a write nobody looked at.
 */
const UNREACHABLE: SystemRunTarget = {
  adapter: new Proxy(
    {},
    {
      get() {
        throw new Error("this run must not reach its database");
      },
    }
  ) as SystemRunTarget["adapter"],
};

function open(title: string): Promise<SystemRun> {
  return openSystemRun(
    { kind: "seed", title, actor: { kind: "system" } },
    UNREACHABLE,
    { marker: "none" }
  );
}

/** What `run` has counted, by verb and collection, as its own `changed` reads it. */
function counted(run: SystemRun): boolean {
  return run.changed;
}

afterEach(() => {
  forgetRecordedSystemWrites();
});

describe("the run a write is counted into", () => {
  it("is the innermost run of the calling flow", async () => {
    const outer = await open("outer");
    const inner = await open("inner");
    await runInSystemRun(outer, async () => {
      await runInSystemRun(inner, async () => {
        currentSystemRun()?.count("created", "posts");
      });
      expect(currentSystemRun()).toBe(outer);
    });
    expect(counted(inner)).toBe(true);
    expect(counted(outer)).toBe(false);
  });

  it("is no run for another flow running at the same time", async () => {
    const run = await open("seed");
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const inside = runInSystemRun(run, async () => {
      await held;
      return currentSystemRun();
    });
    // Another request, served while the run waits: not inside it.
    expect(currentSystemRun()).toBeUndefined();
    release();
    expect(await inside).toBe(run);
  });

  it("is none once the run has ended, for work it left running", async () => {
    const run = await open("plugin");
    let later: () => SystemRun | undefined = () => undefined;
    await runInSystemRun(run, async () => {
      later = () => currentSystemRun();
    });
    await finishSystemRun(run, "finished", { record: "never" });
    expect(run.ended).toBe(true);
    // Still in the run's async context, as a timer it set would be.
    await runInSystemRun(run, async () => {
      expect(later()).toBeUndefined();
      expect(currentSystemRun()).toBeUndefined();
    });
    run.count("created", "posts");
    expect(counted(run)).toBe(false);
  });
});

describe("a system write outside any run", () => {
  /** Record `verb` on `posts` from `callSite`, returning the row written, if any. */
  async function once(
    callSite: string,
    verb: "created" | "deleted"
  ): Promise<unknown> {
    let written: unknown;
    await recordSystemWriteOnce(
      callSite,
      { verb, collection: "posts" },
      async row => {
        written = row;
      }
    );
    return written;
  }

  it("is one row per place per start, counting its first write", async () => {
    expect(await once("collection:posts:created", "created")).toMatchObject({
      actorType: "system",
      userId: "system",
      action: "run",
      collection: "system-runs",
      subjectKind: "settings",
      entryId: "collection:posts:created",
      metadata: {
        run: "system-write",
        outcome: "finished",
        counts: { created: 1 },
        collections: { posts: { created: 1 } },
      },
    });
    expect(await once("collection:posts:created", "created")).toBeUndefined();
    // Another place has its own.
    expect(await once("collection:posts:deleted", "deleted")).toBeDefined();
    // A new start records each place again.
    forgetRecordedSystemWrites();
    expect(await once("collection:posts:created", "created")).toBeDefined();
  });

  it("hands the place back when its row cannot be written", async () => {
    await expect(
      recordSystemWriteOnce(
        "collection:posts:created",
        { verb: "created", collection: "posts" },
        async () => {
          throw new Error("activity_log unavailable");
        }
      )
    ).rejects.toThrow("activity_log unavailable");
    expect(await once("collection:posts:created", "created")).toBeDefined();
  });
});

describe("a system write inside a transaction whose row the adapter cannot vouch for", () => {
  afterEach(() => {
    container.clear();
  });

  it("leaves the place free once the transaction commits, so the next write records it", async () => {
    const commits: (() => unknown)[] = [];
    let inTransaction = true;
    const mark = {};
    // An adapter that holds effects until commit and answers that a write
    // made in its transaction may have been undone.
    container.register("adapter", () => ({
      afterCommit: async (effect: () => unknown) => {
        commits.push(effect);
      },
      transactionInFlow: () =>
        inTransaction
          ? { transaction: mark, madeHereUndone: () => true }
          : undefined,
    }));
    const written: unknown[] = [];
    const write = () =>
      recordSystemWriteOnce(
        "collection:posts:created",
        { verb: "created", collection: "posts" },
        async row => {
          written.push(row);
        }
      );
    await write();
    // The commit.
    inTransaction = false;
    for (const effect of commits.splice(0)) effect();
    await write();
    expect(written).toHaveLength(2);
  });
});

describe("a run that ends while its first marker is still being written", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("is left with no heartbeat once the marker lands", async () => {
    vi.useFakeTimers();
    let land: () => void = () => undefined;
    vi.spyOn(MetaService.prototype, "insertIfAbsent").mockImplementation(
      () =>
        new Promise<void>(resolve => {
          land = resolve;
        })
    );
    vi.spyOn(MetaService.prototype, "delete").mockResolvedValue(undefined);
    // A database that is not SQLite, so the marker is written straight away.
    const target: SystemRunTarget = {
      adapter: {
        getCapabilities: () => ({ dialect: "postgresql" }),
        getDrizzle: () => ({}),
      } as unknown as SystemRunTarget["adapter"],
    };
    const run = await openSystemRun(
      {
        kind: "plugin-start",
        title: "Plugin start-up",
        actor: { kind: "system" },
      },
      target,
      { marker: "first-write" }
    );
    // Its first write starts the marker's insert, still pending when it ends.
    run.count("created", "posts");
    const ending = finishSystemRun(run, "finished", { record: "never" });
    land();
    await ending;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a run whose marker cannot be written", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warns that it keeps none, for a failure other than a missing table", async () => {
    vi.spyOn(MetaService.prototype, "insertIfAbsent").mockRejectedValue(
      new Error("dialect tables not loaded")
    );
    const warned: string[] = [];
    const target: SystemRunTarget = {
      adapter: {
        getCapabilities: () => ({ dialect: "postgresql" }),
        getDrizzle: () => ({}),
      } as unknown as SystemRunTarget["adapter"],
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: (message: string) => {
          warned.push(message);
        },
        error: () => undefined,
      } as unknown as NonNullable<SystemRunTarget["logger"]>,
    };
    const run = await openSystemRun(
      { kind: "seed", title: "Seed", actor: { kind: "system" } },
      target
    );
    await finishSystemRun(run, "finished", { record: "never" });
    expect(warned).toEqual([expect.stringContaining("keeps no marker")]);
  });
});

describe("a run ended in the caller's transaction", () => {
  it("is refused for a run that keeps a marker, which stays open to be ended on its own", async () => {
    const run = await openSystemRun(
      { kind: "seed", title: "Seed", actor: { kind: "system" } },
      UNREACHABLE,
      // A marker from its first write: none written yet, so nothing is reached.
      { marker: "first-write" }
    );
    await expect(
      finishSystemRun(run, "finished", { tx: {} as never })
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(run.ended).toBe(false);
  });
});

describe("why a run failed", () => {
  it("is an error's own code, never its message", () => {
    // A SQLSTATE is a code, and a query error's own is read from its cause.
    expect(
      failureCode(Object.assign(new Error("relation x"), { code: "42P01" }))
    ).toBe("42P01");
    expect(
      failureCode(
        Object.assign(new Error("Failed query: select secret"), {
          cause: Object.assign(new Error("Unknown column"), {
            code: "ER_BAD_FIELD_ERROR",
            errno: 1054,
          }),
        })
      )
    ).toBe("ER_BAD_FIELD_ERROR");
    expect(
      failureCode(
        Object.assign(new Error("Failed query"), {
          cause: { errno: 1054 },
        })
      )
    ).toBe("1054");
    expect(
      failureCode(Object.assign(new Error("x"), { code: "has spaces in it" }))
    ).toBe("Error");
    expect(
      failureCode(
        Object.assign(new Error("password=hunter2"), {
          code: "MIGRATION_TAMPERED",
        })
      )
    ).toBe("MIGRATION_TAMPERED");
    expect(failureCode("boom")).toBe("unknown");
  });
});
