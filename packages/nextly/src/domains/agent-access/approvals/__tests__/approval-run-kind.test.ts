/**
 * A long plan's data run never runs an item that runs only while its approval is answered on the
 * page: one marked as handing a secret over, or one whose operation is page-only. The store keeps
 * such an item alone in its request, so a data run never holds one; this is the guard for a
 * request that reached one however it was stored.
 *
 * What separates a correct step from a plausible broken one: the request ends failed with its own
 * code before any item is marked started or its caller is even read (a step that checked after
 * marking it started, or relied on the run path's refusal alone, would read the caller and build
 * a runner); and an ordinary item still reaches its runner (the control).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeOperation } from "../../../../operations/__tests__/fixtures";
import { assembleOperationList } from "../../../../operations/list";
import { ApprovalRequests } from "../approval-requests";
import {
  APPROVAL_PAGE_ONLY_IN_DATA_RUN,
  approvalRunKind,
} from "../approval-run-kind";
import type { ApprovedRunDeps } from "../run-approved";
import type { ApprovalItem, ApprovalRequestRow } from "../types";

const NOW = Date.parse("2026-12-21T10:42:00.000Z");
const ID = "0b6f3c1e-2d4a-4f5b-9c8d-7e6f5a4b3c2d";

const star = writeOperation({
  id: "posts.star",
  command: ["posts", "star"],
  level: "critical",
});

const keyRequest = writeOperation({
  id: "keys.ask",
  command: ["keys", "ask"],
  level: "critical",
  doors: ["site"],
  pageOnly: true,
  handsOver: true,
});

function itemOf(
  operation: string,
  more: Partial<ApprovalItem> = {}
): ApprovalItem {
  return {
    operation,
    command: operation.split("."),
    input: { id: "1" },
    planId: `plan-${operation}`,
    fingerprint: `fingerprint-${operation}`,
    level: "critical",
    cannotBeUndone: false,
    group: null,
    steps: ["A step"],
    summary: null,
    ...more,
  };
}

/** A running request holding `items`, as a data run's step reads it. */
function running(items: ApprovalItem[]): ApprovalRequestRow {
  return {
    id: ID,
    state: "running",
    personId: "ada",
    callerKind: "agent-pass",
    credentialId: "pass-1",
    credentialFamilyId: "sign-in-1",
    agentName: "Build agent",
    door: "site",
    machine: null,
    environment: "production",
    items,
    summary: {
      title: "A request",
      detail: null,
      counts: [],
      cannotBeUndone: false,
    },
    dedupeKey: null,
    runId: "run-1",
    createdAt: NOW,
    endsAt: NOW + 60 * 60 * 1000,
    decidedAt: NOW,
    decidedBy: "ada",
    decidedVia: "browser",
    decidedDevice: null,
    decidedPlace: null,
    passAtApproval: "standing",
    result: null,
    errorCode: null,
    ranAt: null,
    inputsClearedAt: null,
    updatedAt: NOW,
  };
}

function unreachable(): Promise<never> {
  return Promise.reject(new Error("not reached in these tests"));
}

const requests = new ApprovalRequests({
  db: {
    insert: unreachable,
    select: unreachable,
    count: unreachable,
    updateCount: unreachable,
  },
  notices: () => ({ record: unreachable, remove: unreachable }),
  credentials: { find: unreachable, standingOf: unreachable },
  now: () => NOW,
});

/** One step of the data run over `row`, and what the run's dependencies were asked. */
async function stepOver(row: ApprovalRequestRow) {
  vi.spyOn(requests, "get").mockResolvedValue(row);
  const finish = vi
    .spyOn(requests, "finish")
    .mockImplementation((_id, end) =>
      Promise.resolve({ ...row, state: end.state, errorCode: end.errorCode })
    );
  const saveResults = vi
    .spyOn(requests, "saveResults")
    .mockResolvedValue(false);
  // The caller's credential is never found, so a step that reads it ends the request as gone.
  const find = vi.fn(() => Promise.resolve([]));
  const callerFor = vi.fn(unreachable);
  const deps: ApprovedRunDeps = {
    requests,
    credentials: { find, standingOf: () => Promise.resolve(null) },
    operations: () => assembleOperationList({ core: [star, keyRequest] }),
    callerFor,
    now: () => NOW,
  };
  const kind = approvalRunKind(() => Promise.resolve(deps));
  const outcome = await kind.step({
    runId: "run-1",
    runnerId: "runner-1",
    input: { requestId: ID },
    position: { next: 0 },
    step: 0,
    stepDeadline: new Date(NOW + 60_000),
    now: new Date(NOW),
  });
  return { outcome, finish, saveResults, callerFor, find };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a data run's step", () => {
  it("ends a request holding an item that hands a secret over, before it reads the caller or marks the item started", async () => {
    const step = await stepOver(
      running([itemOf("posts.star", { handsOver: true })])
    );

    expect(step.finish).toHaveBeenCalledWith(ID, {
      state: "failed",
      result: [],
      errorCode: APPROVAL_PAGE_ONLY_IN_DATA_RUN,
    });
    expect(step.outcome.finished).toBeDefined();
    expect(step.saveResults).not.toHaveBeenCalled();
    expect(step.find).not.toHaveBeenCalled();
    expect(step.callerFor).not.toHaveBeenCalled();
  });

  it("ends a request holding a page-only operation even where the item is not marked", async () => {
    const step = await stepOver(running([itemOf(keyRequest.id)]));

    expect(step.finish).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ errorCode: APPROVAL_PAGE_ONLY_IN_DATA_RUN })
    );
    expect(step.callerFor).not.toHaveBeenCalled();
  });

  it("goes on to read the caller for an ordinary item (control)", async () => {
    const step = await stepOver(running([itemOf("posts.star")]));

    expect(step.find).toHaveBeenCalled();
    expect(step.finish).not.toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ errorCode: APPROVAL_PAGE_ONLY_IN_DATA_RUN })
    );
  });
});
