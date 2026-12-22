/**
 * The server's run of an approved request hands a secret over only once the item's result is
 * saved on the request, over a stand-in store, caller and operation list.
 *
 * What separates a correct runner from a plausible broken one: a runner that hands the secret
 * over as soon as the run answers would give it away for a key whose run could not be saved, a
 * key the request then reads as lost; and the control, where the save goes through, shows the
 * runner hands it over at all. The approval page answers a secret only for a request that ran,
 * so its own suites can't tell these apart: this one watches the runner itself.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Nextly } from "../../../../direct-api/nextly";
import { writeOperation } from "../../../../operations/__tests__/fixtures";
import {
  NO_ROWS,
  newWorld,
  personCaller,
} from "../../../../operations/__tests__/run-fixtures";
import type { OperationRunContext } from "../../../../operations/definition";
import { assembleOperationList } from "../../../../operations/list";
import { ApprovalRequests } from "../approval-requests";
import { runApproved, type ApprovedRunDeps } from "../run-approved";
import type { ApprovalItem, ApprovalRequestRow } from "../types";

const NOW = Date.parse("2026-12-21T10:42:00.000Z");
const ID = "0b6f3c1e-2d4a-4f5b-9c8d-7e6f5a4b3c2d";
const SECRET = "nx_live_abcdefgh_ThisIsTheSecretPartOfTheKey000000000";

/** A page-only act that hands a key over, with a plan that reads nothing. */
const keyRequest = writeOperation({
  id: "keys.ask",
  command: ["keys", "ask"],
  level: "critical",
  doors: ["site"],
  input: z.object({ name: z.string() }),
  output: z.object({ id: z.string() }),
  examples: [{ summary: "A key", input: { name: "Deploy bot" } }],
  permission: { kind: "permission", name: "create-api-keys" },
  pageOnly: true,
  handsOver: true,
  plan: () =>
    Promise.resolve({ steps: ["Make a key"], triggers: [], target: {} }),
  run: (context: OperationRunContext) => {
    context.handOver?.({ key: SECRET });
    return Promise.resolve({ id: "key-1" });
  },
});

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

/** Ada's approved request for a key, bound to the plan the stand-in operation makes. */
async function approvedRequest(): Promise<ApprovalRequestRow> {
  const list = await assembleOperationList({ core: [keyRequest] });
  const planned = await list.run(
    {
      operation: keyRequest.id,
      input: { name: "Deploy bot" },
      door: "site",
      caller: personCaller(newWorld(), ["create-api-keys"]),
      dryRun: true,
    },
    {
      approval: { decide: () => Promise.resolve({ kind: "run" }) },
      activity: NO_ROWS,
    }
  );
  const item: ApprovalItem = {
    operation: keyRequest.id,
    command: keyRequest.command,
    input: { name: "Deploy bot" },
    planId: planned.plan?.id ?? "",
    fingerprint: planned.plan?.fingerprint ?? "",
    level: "critical",
    cannotBeUndone: false,
    group: null,
    steps: ["Make a key"],
    summary: null,
    handsOver: true,
  };
  return {
    id: ID,
    state: "approved",
    personId: "user-1",
    callerKind: "agent-pass",
    credentialId: "pass-1",
    credentialFamilyId: "pass-1",
    agentName: "Build agent",
    door: "site",
    machine: null,
    environment: "staging",
    items: [item],
    summary: {
      title: "Make 1 API key",
      detail: null,
      counts: [],
      cannotBeUndone: false,
    },
    dedupeKey: null,
    runId: null,
    createdAt: NOW,
    endsAt: NOW + 60 * 60 * 1000,
    decidedAt: NOW,
    decidedBy: "user-1",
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

/** The runner's dependencies: a standing pass, the stand-in list, and rules letting it run. */
async function depsFor(): Promise<ApprovedRunDeps> {
  const list = await assembleOperationList({ core: [keyRequest] });
  return {
    requests,
    credentials: {
      find: () =>
        Promise.resolve([
          {
            id: "pass-1",
            purpose: "cli-sign-in",
            userId: "user-1",
            familyId: "pass-1",
            parentId: null,
            agentName: null,
            door: "command",
            machine: null,
            refreshTokenHash: null,
            refreshGeneration: 0,
            sessionEpoch: 0,
            createdAt: NOW,
            lastUsedAt: null,
            idleEndsAt: null,
            endsAt: NOW + 60 * 60 * 1000,
            revokedAt: null,
            revokedReason: null,
          },
        ]),
      standingOf: () => Promise.resolve({ isActive: true, sessionEpoch: 0 }),
    },
    operations: () => Promise.resolve(list),
    callerFor: () =>
      Promise.resolve({
        caller: personCaller(newWorld(), ["create-api-keys"]),
        // The stand-in operation reaches no site data, so its handle holds nothing.
        site: { forAccess: () => ({ nextly: {} as unknown as Nextly }) },
        activity: NO_ROWS,
        approval: { decide: () => Promise.resolve({ kind: "run" }) },
      }),
    now: () => NOW,
  };
}

/** Run the approved request with saves answering as `saved` does, and what was handed over. */
async function runWith(saved: (attempt: number) => boolean) {
  const row = await approvedRequest();
  const running = { ...row, state: "running" as const };
  vi.spyOn(requests, "get")
    .mockResolvedValueOnce(row)
    .mockResolvedValue(running);
  vi.spyOn(requests, "withLongRun").mockResolvedValue(row);
  vi.spyOn(requests, "claim").mockResolvedValue(true);
  vi.spyOn(requests, "finish").mockImplementation((_id, end) =>
    Promise.resolve({ ...running, state: end.state })
  );
  let attempt = 0;
  vi.spyOn(requests, "saveResults").mockImplementation(() => {
    attempt += 1;
    return Promise.resolve(saved(attempt));
  });
  const handed: { key: string }[] = [];
  await runApproved(await depsFor(), ID, secret => handed.push(secret));
  return handed;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a secret an approved run hands over", () => {
  it("is never handed over when the item's result could not be saved", async () => {
    // The save marking the item started goes through; the one after its run is lost.
    expect(await runWith(attempt => attempt === 1)).toEqual([]);
  });

  it("is handed over once the item's result is saved (control)", async () => {
    expect(await runWith(() => true)).toEqual([{ key: SECRET }]);
  });
});
