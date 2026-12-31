/**
 * An approved request's long operation: the background run it starts is recorded with the
 * credential the request was made with, so what stops that credential stops the run. An approval
 * lets the run start, and never makes it anybody else's.
 *
 * A plausible broken runner starts the run and names no credential, or its approver's.
 */
import { describe, expect, it, vi } from "vitest";

import type { Nextly } from "../../../../direct-api/nextly";
import {
  queuedStubRun,
  stubExportOperation,
} from "../../../../operations/__tests__/long-run-fixtures";
import { FIXTURE_POSTS } from "../../../../operations/__tests__/local-door-fixtures";
import {
  newWorld,
  NO_ROWS,
  personCaller,
} from "../../../../operations/__tests__/run-fixtures";
import { assembleOperationList } from "../../../../operations/list";
import type { OperationRunRecord } from "../../../../operations/long/runs";
import type { RunCredential } from "../../../data/runs/run-credential";
import { itemRunnerFor } from "../run-approved";
import type { ApprovalItem, ApprovalRequestRow } from "../types";

const PASS: RunCredential = { kind: "agent-pass", id: "pass-1" };
const INPUT = { items: 3 };

/** How an approved run of the stub export ends, as a caller resolved with `startedWith`. */
async function runApprovedExport(startedWith: RunCredential | undefined) {
  const list = await assembleOperationList({ core: [stubExportOperation] });
  const run = queuedStubRun();
  const start = vi.fn(() => Promise.resolve(run));
  const record = { start } as unknown as OperationRunRecord;
  const caller = {
    caller: personCaller(newWorld(), [`update-${FIXTURE_POSTS}`]),
    site: { forAccess: () => ({ nextly: {} as unknown as Nextly }) },
    activity: NO_ROWS,
    approval: { decide: () => Promise.resolve({ kind: "run" as const }) },
  };
  const runs = { record, operations: list.operations };
  const planned = await list.run(
    {
      operation: stubExportOperation.id,
      input: INPUT,
      door: "site",
      caller: caller.caller,
      dryRun: true,
    },
    { ...caller, runs, startedWith: PASS }
  );
  const item = {
    operation: stubExportOperation.id,
    input: INPUT,
    planId: planned.plan?.id ?? "",
    fingerprint: planned.plan?.fingerprint ?? "",
  } as unknown as ApprovalItem;
  const request = {
    id: "request-1",
    door: "site",
    items: [item],
  } as unknown as ApprovalRequestRow;
  const runner = await itemRunnerFor(
    {
      operations: () => Promise.resolve(list),
      callerFor: () =>
        Promise.resolve({
          ...caller,
          ...(startedWith === undefined ? {} : { startedWith }),
        }),
      runs: () => record,
    },
    request,
    "page-decision"
  );
  return { outcome: await runner.run(item), start };
}

describe("an approved long operation", () => {
  it("starts its background run with the credential the request was made with", async () => {
    const { outcome, start } = await runApprovedExport(PASS);
    expect(outcome.status).toBe("started");
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        startedWith: PASS,
        needs: [`update-${FIXTURE_POSTS}`],
        askedEarlier: true,
      })
    );
  });

  it("starts none where the runner names no credential", async () => {
    const { outcome, start } = await runApprovedExport(undefined);
    expect(outcome.status).toBe("failed");
    expect(start).not.toHaveBeenCalled();
  });
});
