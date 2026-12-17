/**
 * How a job's end reads as its run's: the outcome, the attempts and a failure's
 * code, a retry set aside rather than recorded, all through the one savepoint
 * writer; an end outside any attempt; and whether a job is still going.
 *
 * The run machinery is stood in for here: what it writes is held by
 * `domains/audit/__tests__/job-and-release-runs.integration.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import * as systemRun from "../../audit/system-run";
import { endSetAsideJobIn, recordJobRunIn } from "../job-run-row";
import { jobRunOwnerState } from "../job-run-owner";
import type { JobsTx } from "../jobs-repository";

const DB = { drizzle: true };
const tx = { getDrizzle: () => DB } as unknown as JobsTx;
const run = { id: "job-1", kind: "job" } as unknown as systemRun.SystemRun;

afterEach(() => {
  vi.restoreAllMocks();
});

/** The savepoint writer, running what it is handed on the transaction's handle. */
function throughWriter() {
  const recordRunEndIn = vi
    .spyOn(systemRun, "recordRunEndIn")
    .mockImplementation(async (_tx, _run, _ending, write) => {
      await write(DB as never);
    });
  const finish = vi
    .spyOn(systemRun, "finishSystemRun")
    .mockResolvedValue(undefined);
  const setAside = vi
    .spyOn(systemRun, "setAsideSystemRun")
    .mockResolvedValue(undefined);
  return { recordRunEndIn, finish, setAside };
}

describe("a job's end, as its run records it", () => {
  it("records nothing for an attempt with no run", async () => {
    const { recordRunEndIn } = throughWriter();
    await recordJobRunIn(tx, undefined, "done", 1);
    expect(recordRunEndIn).not.toHaveBeenCalled();
  });

  it("sets a retried attempt aside, through the savepoint writer", async () => {
    const { recordRunEndIn, finish, setAside } = throughWriter();
    await recordJobRunIn(tx, { run, attempts: 1 }, "retry");
    expect(recordRunEndIn).toHaveBeenCalledWith(
      tx,
      run,
      "set-aside",
      expect.any(Function)
    );
    expect(setAside).toHaveBeenCalledWith(run, { tx: DB });
    expect(finish).not.toHaveBeenCalled();
  });

  it("finishes a done job as finished, with its attempts", async () => {
    const { finish } = throughWriter();
    await recordJobRunIn(
      tx,
      { run, attempts: 2, failedReason: "TypeError" },
      "done"
    );
    expect(finish).toHaveBeenCalledWith(run, "finished", {
      tx: DB,
      facts: { attempts: 2 },
    });
  });

  it("gives a failure's code only to a job that failed for good", async () => {
    const { finish } = throughWriter();
    await recordJobRunIn(
      tx,
      { run, attempts: 3, failedReason: "TypeError" },
      "failed"
    );
    await recordJobRunIn(
      tx,
      { run, attempts: 3, failedReason: "TypeError" },
      "cancelled",
      1
    );
    expect(finish.mock.calls).toEqual([
      [
        run,
        "failed",
        { tx: DB, facts: { attempts: 3, failedReason: "TypeError" } },
      ],
      [run, "cancelled", { tx: DB, facts: { attempts: 1 } }],
    ]);
  });
});

describe("a job ended outside any attempt", () => {
  it("records what its earlier attempts kept, as cancelled, where the app holds a database", async () => {
    const target = { adapter: {} } as unknown as systemRun.SystemRunTarget;
    vi.spyOn(systemRun, "appSystemRunTarget").mockReturnValue(target);
    const end = vi
      .spyOn(systemRun, "endSetAsideRunIn")
      .mockResolvedValue(undefined);
    await endSetAsideJobIn(tx, "job-1", "cancelled");
    expect(end).toHaveBeenCalledWith(
      tx,
      target,
      { kind: "job", id: "job-1" },
      "cancelled"
    );
  });

  it("records nothing where the app holds no database", async () => {
    vi.spyOn(systemRun, "appSystemRunTarget").mockReturnValue(undefined);
    const end = vi.spyOn(systemRun, "endSetAsideRunIn");
    await endSetAsideJobIn(tx, "job-1", "cancelled");
    expect(end).not.toHaveBeenCalled();
  });
});

describe("whether a job is still going", () => {
  it("reads waiting and running as going, every end as ended, and no row as gone", async () => {
    const stateOf = (state: string | undefined) =>
      jobRunOwnerState(
        {
          select: async <T>() =>
            (state === undefined ? [] : [{ state }]) as T[],
        },
        "job-1"
      );
    expect(await stateOf("pending")).toBe("live");
    expect(await stateOf("running")).toBe("live");
    expect(await stateOf("done")).toBe("ended");
    expect(await stateOf("failed")).toBe("ended");
    expect(await stateOf("cancelled")).toBe("ended");
    expect(await stateOf(undefined)).toBe("gone");
  });
});
