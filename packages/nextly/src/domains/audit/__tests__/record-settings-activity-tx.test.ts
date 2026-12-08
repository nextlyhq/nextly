/**
 * A settings row handed its change's transaction is written in it, and a
 * failure to write it reaches the change; the site's own change is recorded
 * as the System, never as the actor it was handed; and a run recorded as
 * one (`run`) is always a row of its own, never counted into a system run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { recordSettingsActivity } from "../record-settings-activity";
import { countRunWrite, currentSystemRun } from "../system-run";

vi.mock("../system-run", async importOriginal => ({
  ...(await importOriginal<typeof import("../system-run")>()),
  currentSystemRun: vi.fn(() => undefined),
  countRunWrite: vi.fn(async () => {}),
}));

const service = {
  logActivity: vi.fn(async (_row: unknown) => {}),
  logActivityOrThrow: vi.fn(async (_row: unknown) => {}),
  logActivityInTx: vi.fn(async (_tx: unknown, _row: unknown) => {}),
};

beforeEach(() => {
  container.register("activityLogService", () => service);
});

afterEach(() => {
  container.clear();
  vi.clearAllMocks();
});

const input = {
  action: "update" as const,
  collection: "webhooks" as const,
  entityId: "w1",
  entityTitle: "Orders",
  changedFields: ["enabled"],
  actor: { type: "user" as const, id: "u1" },
};

describe("recordSettingsActivity with the change's transaction", () => {
  it("writes the row through the transaction it is handed, and nowhere else", async () => {
    const tx = { marker: "the change's transaction" };
    await recordSettingsActivity(input, { tx });
    expect(service.logActivityInTx).toHaveBeenCalledTimes(1);
    expect(service.logActivityInTx.mock.calls[0]?.[0]).toBe(tx);
    expect(service.logActivity).not.toHaveBeenCalled();
    expect(service.logActivityOrThrow).not.toHaveBeenCalled();
  });

  it("lets a failed write reach the change, so the change rolls back with it", async () => {
    service.logActivityInTx.mockRejectedValueOnce(new Error("insert refused"));
    await expect(recordSettingsActivity(input, { tx: {} })).rejects.toThrow(
      "insert refused"
    );
  });

  it("writes after the change, as it always did, when handed no transaction", async () => {
    await recordSettingsActivity(input);
    expect(service.logActivity).toHaveBeenCalledTimes(1);
    expect(service.logActivityInTx).not.toHaveBeenCalled();
  });

  it("records the site's own change as the System, whoever it was handed", async () => {
    await recordSettingsActivity(
      { ...input, actor: { type: "user", id: "u1" }, bySite: true },
      { tx: {} }
    );
    expect(service.logActivityInTx.mock.calls[0]?.[1]).toMatchObject({
      actorType: "system",
      userId: "system",
    });
  });
});

describe("recordSettingsActivity with a run's own row", () => {
  /** A system run open around the write, as an import or a job holds one. */
  function insideASystemRun(): void {
    vi.mocked(currentSystemRun).mockReturnValue({
      id: "run-1",
    } as ReturnType<typeof currentSystemRun>);
  }

  afterEach(() => vi.mocked(currentSystemRun).mockReturnValue(undefined));

  it("writes a run as its own row with the action run, even inside a system run", async () => {
    insideASystemRun();
    await recordSettingsActivity({
      ...input,
      action: "run",
      collection: "operation-runs",
      changedFields: undefined,
      metadata: { operation: "posts.publish", outcome: "done" },
    });
    expect(countRunWrite).not.toHaveBeenCalled();
    expect(service.logActivity).toHaveBeenCalledTimes(1);
    expect(service.logActivity.mock.calls[0]?.[0]).toMatchObject({
      action: "run",
      collection: "operation-runs",
      subjectKind: "settings",
    });
  });

  it("counts a settings change made inside a system run into it, as before (control)", async () => {
    insideASystemRun();
    await recordSettingsActivity(input);
    expect(countRunWrite).toHaveBeenCalledTimes(1);
    expect(service.logActivity).not.toHaveBeenCalled();
  });
});
