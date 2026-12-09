/**
 * How a release's end reads as its run's: one carried run per due release,
 * the outcome and a stop's reason, the person who last scheduled it, all
 * through the one savepoint writer; an end outside the drain; and whether a
 * release is still going.
 *
 * The run machinery is stood in for here: what it writes is held by
 * `domains/audit/__tests__/job-and-release-runs.integration.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import * as systemRun from "../../audit/system-run";
import * as releaseEvents from "../release-events";
import { releaseRunOwnerState } from "../release-run-owner";
import { endSetAsideReleaseIn, openReleaseRuns } from "../release-run-rows";
import type { ReleasesTxApi } from "../releases-repository";

const DB = { drizzle: true };
const tx = { getDrizzle: () => DB } as unknown as ReleasesTxApi;
const target = { adapter: {} } as unknown as systemRun.SystemRunTarget;

afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs opened by id, the savepoint writer running what it is handed. */
function standIns() {
  const opened = new Map<string, systemRun.SystemRunSpec>();
  vi.spyOn(systemRun, "openSystemRun").mockImplementation(async spec => {
    opened.set(spec.id ?? "", spec);
    return { id: spec.id, kind: spec.kind } as unknown as systemRun.SystemRun;
  });
  vi.spyOn(systemRun, "recordRunEndIn").mockImplementation(
    async (_tx, _run, _ending, write) => {
      await write(DB as never);
    }
  );
  const finish = vi
    .spyOn(systemRun, "finishSystemRun")
    .mockResolvedValue(undefined);
  const setAside = vi
    .spyOn(systemRun, "setAsideSystemRun")
    .mockResolvedValue(undefined);
  return { opened, finish, setAside };
}

/** The latest schedule as `release-events` reads it. */
function latestSchedule(actorKind: string, actorId: string | null) {
  vi.spyOn(releaseEvents, "latestScheduleOf").mockResolvedValue({
    kind: "scheduled",
    actorKind,
    actorId,
  });
}

describe("a pass's release runs", () => {
  it("opens one carried run per due release, as the release for its creator, or the system for none", async () => {
    const { opened } = standIns();
    const spy = vi.mocked(systemRun.openSystemRun);
    await openReleaseRuns(target, [
      { id: "r1", title: "Spring", createdBy: "ada" },
      { id: "r2", title: "Summer", createdBy: null },
    ]);
    expect(opened.get("r1")).toMatchObject({
      kind: "scheduled-run",
      title: "Spring",
      actor: { kind: "release", userId: "ada" },
    });
    expect(opened.get("r2")?.actor).toEqual({ kind: "system" });
    expect(spy.mock.calls.map(call => call[2])).toEqual([
      { marker: "carried" },
      { marker: "carried" },
    ]);
  });

  it("records a publish as finished, for the person who last scheduled it", async () => {
    const { finish } = standIns();
    latestSchedule("person", "sara");
    const runs = await openReleaseRuns(target, [
      { id: "r1", title: "Spring", createdBy: "ada" },
    ]);
    await runs.endIn(tx, "r1", { outcome: "published" });
    expect(finish).toHaveBeenCalledWith(expect.anything(), "finished", {
      tx: DB,
      actor: { kind: "release", userId: "sara" },
    });
  });

  it("records a stop as failed with its reason, for the creator when a key scheduled it", async () => {
    const { finish } = standIns();
    latestSchedule("apiKey", "key-1");
    const runs = await openReleaseRuns(target, [
      { id: "r1", title: "Spring", createdBy: "ada" },
    ]);
    await runs.endIn(tx, "r1", { outcome: "stopped", reason: "not-approved" });
    await runs.endIn(tx, "r1", { outcome: "stopped" });
    expect(finish.mock.calls.map(call => [call[1], call[2]])).toEqual([
      [
        "failed",
        {
          tx: DB,
          actor: { kind: "release", userId: "ada" },
          facts: { failedReason: "not-approved" },
        },
      ],
      [
        "failed",
        {
          tx: DB,
          actor: { kind: "release", userId: "ada" },
          facts: { failedReason: "stopped" },
        },
      ],
    ]);
  });

  it("records nothing for a release the pass has no run for, and sets every run aside at its end", async () => {
    const { finish, setAside } = standIns();
    const runs = await openReleaseRuns(target, [
      { id: "r1", title: "Spring", createdBy: "ada" },
      { id: "r2", title: "Summer", createdBy: "ada" },
    ]);
    await runs.endIn(tx, "elsewhere", { outcome: "published" });
    expect(finish).not.toHaveBeenCalled();
    await runs.setAsideRest();
    expect(setAside).toHaveBeenCalledTimes(2);
  });
});

describe("a release ended outside the drain", () => {
  it("records what earlier passes kept, cancelled, for who last scheduled it", async () => {
    vi.spyOn(systemRun, "appSystemRunTarget").mockReturnValue(target);
    const end = vi
      .spyOn(systemRun, "endSetAsideRunIn")
      .mockResolvedValue(undefined);
    latestSchedule("person", "sara");

    await endSetAsideReleaseIn(tx, "r1", { outcome: "cancelled" });

    expect(end).toHaveBeenCalledWith(
      tx,
      target,
      { kind: "scheduled-run", id: "r1" },
      "cancelled",
      { actorOf: expect.any(Function) }
    );
    const actorOf = end.mock.calls[0]?.[4]?.actorOf;
    expect(await actorOf?.({ kind: "release", userId: "ada" })).toEqual({
      kind: "release",
      userId: "sara",
    });
  });

  it("falls back to the creator its run kept when no person scheduled it", async () => {
    vi.spyOn(systemRun, "appSystemRunTarget").mockReturnValue(target);
    const end = vi
      .spyOn(systemRun, "endSetAsideRunIn")
      .mockResolvedValue(undefined);
    latestSchedule("system", null);

    await endSetAsideReleaseIn(tx, "r1", {
      outcome: "stopped",
      reason: "document-problem",
    });

    const options = end.mock.calls[0]?.[4];
    expect(options?.facts).toEqual({ failedReason: "document-problem" });
    expect(
      await options?.actorOf?.({ kind: "release", userId: "ada" })
    ).toEqual({ kind: "release", userId: "ada" });
  });
});

describe("whether a release is still going", () => {
  it("reads a draft or scheduled release as going, every end as ended, and no row as gone", async () => {
    const stateOf = (state: string | undefined) =>
      releaseRunOwnerState(
        {
          select: async <T>() =>
            (state === undefined ? [] : [{ state }]) as T[],
        },
        "r1"
      );
    expect(await stateOf("draft")).toBe("live");
    expect(await stateOf("scheduled")).toBe("live");
    expect(await stateOf("published")).toBe("ended");
    expect(await stateOf("blocked")).toBe("ended");
    expect(await stateOf("cancelled")).toBe("ended");
    expect(await stateOf(undefined)).toBe("gone");
  });
});
