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
import { NextlyError } from "../../../../errors/nextly-error";
import { writeOperation } from "../../../../operations/__tests__/fixtures";
import {
  NO_ROWS,
  newWorld,
  personCaller,
} from "../../../../operations/__tests__/run-fixtures";
import type {
  OperationApiKeysContext,
  OperationRunContext,
} from "../../../../operations/definition";
import { assembleOperationList } from "../../../../operations/list";
import { ApprovalRequests } from "../approval-requests";
import type { ApprovalRunEnd } from "../approval-requests";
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

/**
 * The person's keys, as the run path hands them to an operation that hands a secret over (it
 * refuses one it would hand none): the stand-in operation makes its key itself, so none is used.
 */
const NO_KEYS: OperationApiKeysContext = {
  grants: unreachable,
  agentMarkStored: unreachable,
  make: unreachable,
};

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
      apiKeys: NO_KEYS,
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
async function depsFor(operation = keyRequest): Promise<ApprovedRunDeps> {
  const list = await assembleOperationList({ core: [operation] });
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
            // A CLI sign-in carries none of an AI-app pass's columns.
            connectionId: null,
            allowedByRoles: null,
            audience: null,
            clientId: null,
            redirectUri: null,
            codeChallenge: null,
            scope: null,
            ceiling: null,
            issuedBy: null,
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
        apiKeys: NO_KEYS,
      }),
    now: () => NOW,
  };
}

/**
 * Run the approved request with saves answering as `saved` does (throwing where it throws), and
 * answer what was handed over, with how the request was ended.
 */
async function runEnding(
  saved: (attempt: number) => boolean,
  operation = keyRequest
) {
  const row = await approvedRequest();
  const running = { ...row, state: "running" as const };
  vi.spyOn(requests, "get")
    .mockResolvedValueOnce(row)
    .mockResolvedValue(running);
  vi.spyOn(requests, "withLongRun").mockResolvedValue(row);
  vi.spyOn(requests, "claim").mockResolvedValue(true);
  const ends: ApprovalRunEnd[] = [];
  vi.spyOn(requests, "finish").mockImplementation((_id, end) => {
    ends.push(end);
    return Promise.resolve({ ...running, state: end.state });
  });
  let attempt = 0;
  vi.spyOn(requests, "saveResults").mockImplementation(() => {
    attempt += 1;
    try {
      return Promise.resolve(saved(attempt));
    } catch (error) {
      return Promise.reject(error);
    }
  });
  const handed: { key: string }[] = [];
  await runApproved(await depsFor(operation), ID, secret =>
    handed.push(secret)
  );
  return { handed, end: ends.at(-1) };
}

/** Run the approved request with saves answering as `saved` does, and what was handed over. */
async function runWith(saved: (attempt: number) => boolean) {
  return (await runEnding(saved)).handed;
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

/**
 * A request whose key may have been made and was never shown ends as a lost hand-over:
 * interrupted, which the page reads, with the item that hands over, as "the key may have been
 * made: check API keys and revoke it". What separates this from a plausible broken runner: one
 * that ends any failure after the run as failed with the failure's own code, which the page reads
 * as an ordinary part-way stop, saying nothing of a key to revoke.
 */
describe("a hand-over lost after the key was made", () => {
  it("ends the request interrupted, handing nothing over, when the save after the run throws", async () => {
    const { handed, end } = await runEnding(attempt => {
      if (attempt === 2) throw NextlyError.internal();
      return true;
    });

    expect(handed).toEqual([]);
    expect(end).toMatchObject({
      state: "failed",
      errorCode: "APPROVAL_RUN_INTERRUPTED",
    });
    expect(JSON.stringify(end)).not.toContain(SECRET);
  });

  it("ends the request interrupted when the key was written but neither confirmed nor revoked", async () => {
    const unconfirmed = writeOperation({
      ...keyRequest,
      run: () => Promise.reject(NextlyError.apiKeyUnconfirmed()),
    });
    const { handed, end } = await runEnding(() => true, unconfirmed);

    expect(handed).toEqual([]);
    expect(end).toMatchObject({
      state: "failed",
      errorCode: "APPROVAL_RUN_INTERRUPTED",
    });
  });

  it("keeps a failure before the item's run to its own code (control)", async () => {
    // The save marking the item started throws: nothing ran, no key was made.
    const { handed, end } = await runEnding(() => {
      throw NextlyError.internal();
    });

    expect(handed).toEqual([]);
    expect(end).toMatchObject({ state: "failed", errorCode: "INTERNAL_ERROR" });
  });
});
