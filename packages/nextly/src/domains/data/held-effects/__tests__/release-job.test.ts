/**
 * The job a run's end queues: one flush naming every cached read the run's
 * writes made stale, refused until it lands for good; the run's rows removed;
 * then `data.imported` announced in process once, its handlers waited for.
 * Repeated, it expires nothing twice it has removed, and announces again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { getEventBus, resetEventBus } from "../../../../events/event-bus";
import type { JobContext } from "../../../jobs/job-registry";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../../../revalidation/types";
import type { DataImported } from "../end-held-run";
import type { HeldDeleteDb, HeldReadDb } from "../held-writes";
import { createHeldReleaseJob, DATA_IMPORTED_EVENT } from "../release-job";

afterEach(() => {
  resetEventBus();
});

const IMPORTED: DataImported = {
  runId: "run-1",
  kind: "import",
  outcome: "finished",
  collections: { posts: { created: 2, updated: 0 } },
  singles: {},
};

/** The run's rows, until the job removes them; and what happened, in order. */
function site(expires: unknown[]) {
  let rows = expires.map(value => ({ expires: value }));
  const order: string[] = [];
  const db = {
    select: async (_table: string, options?: { offset?: number }) =>
      (options?.offset ?? 0) === 0 ? rows : [],
    delete: async () => {
      order.push("forget");
      const removed = rows.length;
      rows = [];
      return removed;
    },
  } as unknown as HeldReadDb & HeldDeleteDb;
  return { db, order };
}

function context(): JobContext {
  return {
    jobId: "job-1",
    attempt: 1,
    now: new Date(),
    deadline: new Date(Date.now() + 60_000),
  } as unknown as JobContext;
}

describe("the held writes release job", () => {
  it("flushes once for every row, removes the rows, then announces once and waits for its handlers", async () => {
    const { db, order } = site([
      { tags: ["nextly:posts", "nextly:posts:id:p1"] },
      JSON.stringify({ tags: ["nextly:posts", "nextly:posts:id:p2"] }),
    ]);
    const flushes: RevalidationIntent[][] = [];
    const revalidator: CacheRevalidator = {
      flush: intents => {
        order.push("flush");
        flushes.push(intents);
      },
    };
    let rebuilt = false;
    getEventBus().on<DataImported>(DATA_IMPORTED_EVENT, async event => {
      order.push(`announce ${event.payload.runId}`);
      await new Promise(resolve => setTimeout(resolve, 20));
      rebuilt = true;
    });
    const job = createHeldReleaseJob({
      db: () => db,
      revalidator: () => revalidator,
    });

    await job.handler(IMPORTED, context());

    expect(flushes).toEqual([
      [{ tags: ["nextly:posts", "nextly:posts:id:p1", "nextly:posts:id:p2"] }],
    ]);
    expect(order).toEqual(["flush", "forget", "announce run-1"]);
    // The job returned only once the handler it set off had finished.
    expect(rebuilt).toBe(true);
  });

  it("is refused while a tag is only kept in this process, so it is tried again, and nothing is removed or announced", async () => {
    const { db, order } = site([{ tags: ["nextly:posts"] }]);
    const announced = vi.fn();
    getEventBus().on(DATA_IMPORTED_EVENT, announced);
    const job = createHeldReleaseJob({
      db: () => db,
      revalidator: () => ({
        flush: () => ({
          deferredTags: ["nextly:posts"],
          keptInProcess: ["nextly:posts"],
        }),
      }),
    });

    await expect(job.handler(IMPORTED, context())).rejects.toThrow();
    expect(order).toEqual([]);
    expect(announced).not.toHaveBeenCalled();
  });

  it("repeated after its rows are gone, flushes nothing and announces again", async () => {
    const { db } = site([{ tags: ["nextly:posts"] }]);
    const flush = vi.fn();
    const announced = vi.fn();
    getEventBus().on(DATA_IMPORTED_EVENT, announced);
    const job = createHeldReleaseJob({
      db: () => db,
      revalidator: () => ({ flush }),
    });

    await job.handler(IMPORTED, context());
    await job.handler(IMPORTED, context());

    expect(flush).toHaveBeenCalledTimes(1);
    expect(announced).toHaveBeenCalledTimes(2);
  });

  it("is refused while a handler is still running at its wait's end, so the announcement is owed again", async () => {
    const { db } = site([{ tags: ["nextly:posts"] }]);
    getEventBus().on(DATA_IMPORTED_EVENT, async () => {
      await new Promise(resolve => setTimeout(resolve, 500));
    });
    const job = createHeldReleaseJob({
      db: () => db,
      revalidator: () => ({ flush: vi.fn() }),
    });
    // A deadline that leaves the handlers a moment, less than they take.
    const shortly = {
      ...context(),
      deadline: new Date(Date.now() + 2_100),
    } as JobContext;

    await expect(job.handler(IMPORTED, shortly)).rejects.toThrow();
  });

  it("refuses an input that is not a run's end", async () => {
    const { db } = site([]);
    const job = createHeldReleaseJob({
      db: () => db,
      revalidator: () => undefined,
    });
    await expect(
      job.handler(
        { ...IMPORTED, outcome: "maybe" } as unknown as DataImported,
        context()
      )
    ).rejects.toThrow();
  });
});
