/**
 * The approval page's answer for a request whose run hands a secret over (an API key an agent
 * asked for), over a stand-in store and a stand-in runner that hands the secret over as the real
 * one does: once its item's result is saved.
 *
 * What separates a correct route from a plausible broken one:
 * - the secret goes inside the decision's item (`item.handOver.key`), exactly once in the body,
 *   and only for a request that ran: a run that ended otherwise after handing it over shows none;
 * - a read of the request afterwards, a lost hand-over's included, holds no secret, says the
 *   item hands one over so the page can say the key may have been made, and is never stored by a
 *   cache.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../../../auth/middleware";
import { ApprovalRequests } from "../../../domains/agent-access/approvals/approval-requests";
import type { ApprovedRunDeps } from "../../../domains/agent-access/approvals/run-approved";
import type {
  ApprovalItem,
  ApprovalRequestRow,
} from "../../../domains/agent-access/approvals/types";
import { writeOperation } from "../../../operations/__tests__/fixtures";
import { assembleOperationList } from "../../../operations/list";
import { createApprovalPageHandlers } from "../page-routes";

const SECRET = "nx_live_abcdefgh_ThisIsTheSecretPartOfTheKey000000000";

/** The runner, as the route calls it: what it hands over and what it answers, set per test. */
const runner = vi.hoisted(() => ({
  handOver: null as { key: string } | null,
  answer: null as unknown,
  calls: 0,
}));

vi.mock(
  "../../../domains/agent-access/approvals/run-approved",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../domains/agent-access/approvals/run-approved")
    >()),
    runApproved: (
      _deps: unknown,
      _id: string,
      onHandOver?: (secret: { key: string }) => void
    ) => {
      runner.calls += 1;
      if (runner.handOver !== null) onHandOver?.(runner.handOver);
      return Promise.resolve(runner.answer);
    },
  })
);

const SITE = "http://localhost";
const ID = "0b6f3c1e-2d4a-4f5b-9c8d-7e6f5a4b3c2d";
const NOW = Date.parse("2026-12-21T10:42:00.000Z");

const keyRequest = writeOperation({
  id: "keys.ask",
  command: ["keys", "ask"],
  level: "critical",
  doors: ["site"],
  permission: { kind: "permission", name: "create-api-keys" },
  pageOnly: true,
  handsOver: true,
});

const item: ApprovalItem = {
  operation: keyRequest.id,
  command: keyRequest.command,
  input: { name: "Deploy bot" },
  planId: "plan-1",
  fingerprint: "fingerprint-1",
  level: "critical",
  cannotBeUndone: false,
  group: "people-roles-and-keys",
  steps: ['Make an API key "Deploy bot"'],
  summary: {
    action: "Make",
    count: 1,
    unit: { one: "API key", other: "API keys" },
  },
  handsOver: true,
};

function row(
  state: ApprovalRequestRow["state"],
  more: Partial<ApprovalRequestRow> = {}
): ApprovalRequestRow {
  return {
    id: ID,
    state,
    personId: "ada",
    callerKind: "agent-pass",
    credentialId: "pass-1",
    credentialFamilyId: "sign-in-1",
    agentName: "Build agent",
    door: "site",
    machine: null,
    environment: "staging",
    items: [item],
    summary: {
      title: "Make 1 API key",
      detail: null,
      counts: [{ action: "Make", count: 1, unit: item.summary?.unit ?? null }],
      cannotBeUndone: false,
    },
    dedupeKey: null,
    runId: null,
    createdAt: NOW,
    endsAt: NOW + 60 * 60 * 1000,
    decidedAt: null,
    decidedBy: null,
    decidedVia: null,
    decidedDevice: null,
    decidedPlace: null,
    passAtApproval: null,
    result: null,
    errorCode: null,
    ranAt: null,
    inputsClearedAt: null,
    updatedAt: NOW,
    ...more,
  };
}

/** The request as its run left it: ran, its result naming the key but never its secret. */
const RAN = row("ran", {
  decidedBy: "ada",
  decidedAt: NOW,
  ranAt: NOW,
  items: [{ ...item, input: null, steps: null }],
  result: [
    {
      operation: keyRequest.id,
      status: "done",
      exitCode: 0,
      result: {
        id: "key-1",
        prefix: "nx_live_abcdefgh",
        name: "Deploy bot",
        holder: "Ada",
      },
    },
  ],
});

/** A run that stopped after the key may have been made: interrupted, no result saved. */
const LOST = row("failed", {
  decidedBy: "ada",
  decidedAt: NOW,
  items: [{ ...item, input: null, steps: null }],
  result: [],
  errorCode: "APPROVAL_RUN_INTERRUPTED",
});

function unreachable(): Promise<never> {
  return Promise.reject(new Error("the store is not reached in these tests"));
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

const ada: AuthContext = {
  userId: "ada",
  userName: "Ada",
  permissions: [],
  roles: [],
  authMethod: "session",
};

function handlers() {
  const run: ApprovedRunDeps = {
    requests,
    credentials: { find: unreachable, standingOf: unreachable },
    operations: () => assembleOperationList({ core: [keyRequest] }),
    callerFor: unreachable,
    now: () => NOW,
  };
  return createApprovalPageHandlers({
    authenticate: () => Promise.resolve(ada),
    load: () =>
      Promise.resolve({
        runs: () => Promise.resolve(run),
        holds: () => () => Promise.resolve(true),
        mayPerform: () => () => Promise.resolve(true),
        aiAccess: async () => ({ level: "full", lockedBy: null }),
        placeSources: { vercel: false, cloudflare: false },
      }),
  });
}

async function approve(): Promise<{
  status: number;
  text: string;
  cache: string | null;
}> {
  const response = await handlers().decideApproval(
    new Request(`${SITE}/api/approvals/${ID}/decision`, {
      method: "POST",
      headers: {
        cookie: "nextly_session=stand-in",
        origin: SITE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ approve: true }),
    }),
    ID
  );
  return {
    status: response.status,
    text: await response.text(),
    cache: response.headers.get("cache-control"),
  };
}

async function read(): Promise<{ text: string; cache: string | null }> {
  const response = await handlers().readApproval(
    new Request(`${SITE}/api/approvals/${ID}`, {
      headers: { cookie: "nextly_session=stand-in" },
    }),
    ID
  );
  return {
    text: await response.text(),
    cache: response.headers.get("cache-control"),
  };
}

/** How many times `needle` appears in `text`. */
function timesIn(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

afterEach(() => {
  runner.handOver = null;
  runner.answer = null;
  runner.calls = 0;
  vi.restoreAllMocks();
});

describe("the decision on a request whose run hands a key over", () => {
  it("answers the key once, inside the item, as the key routes answer a new key", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    vi.spyOn(requests, "decide").mockResolvedValue({
      decided: true,
      request: row("approved", { decidedBy: "ada", decidedAt: NOW }),
    });
    runner.handOver = { key: SECRET };
    runner.answer = RAN;

    const answer = await approve();
    const body = JSON.parse(answer.text) as Record<string, unknown>;

    expect(answer.status).toBe(200);
    expect(answer.cache).toContain("no-store");
    expect(body).toMatchObject({
      message: "Approved. It ran.",
      item: { id: ID, state: "ran", handOver: { key: SECRET } },
    });
    // Not a field of its own beside the item, and nowhere else in the body.
    expect(Object.keys(body).sort()).toEqual(["item", "message"]);
    expect(timesIn(answer.text, SECRET)).toBe(1);
  });

  it("answers no key for a request whose run did not end ran", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    vi.spyOn(requests, "decide").mockResolvedValue({
      decided: true,
      request: row("approved", { decidedBy: "ada", decidedAt: NOW }),
    });
    runner.handOver = { key: SECRET };
    runner.answer = LOST;

    const answer = await approve();

    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain(SECRET);
    expect(answer.text).not.toContain("handOver");
  });
});

/**
 * A decision posted again once the request has run: its key was answered once, with the first
 * decision. What separates a correct route from a plausible broken one: a route that took the
 * request's run up again for any decision of the person who approved it (not only one whose run
 * never started) would run it again and answer a second key; a route keeping the key it answered
 * would answer it again to a later decision that hands nothing over.
 */
describe("a decision after the request ran", () => {
  it("answers decided already (409) with no key, and runs nothing", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(RAN);
    vi.spyOn(requests, "decide").mockResolvedValue({
      decided: false,
      request: RAN,
    });
    // Were the run taken up again, it would hand a key over.
    runner.handOver = { key: SECRET };
    runner.answer = RAN;

    const answer = await approve();

    expect(answer.status).toBe(409);
    expect(answer.text).not.toContain(SECRET);
    expect(answer.text).not.toContain("handOver");
    expect(runner.calls).toBe(0);
  });

  it("answers no key to a left-behind approval whose run another runner finished, after one that did", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    vi.spyOn(requests, "decide").mockResolvedValueOnce({
      decided: true,
      request: row("approved", { decidedBy: "ada", decidedAt: NOW }),
    });
    runner.handOver = { key: SECRET };
    runner.answer = RAN;
    expect(timesIn((await approve()).text, SECRET)).toBe(1);

    // Approved and never started as this decision found it, so the route takes its run up: the
    // runner finds it already ran elsewhere and hands nothing over.
    vi.spyOn(requests, "decide").mockResolvedValueOnce({
      decided: false,
      request: row("approved", { decidedBy: "ada", decidedAt: NOW }),
    });
    runner.handOver = null;
    const again = await approve();

    expect(again.status).toBe(200);
    expect(runner.calls).toBe(2);
    expect(again.text).not.toContain(SECRET);
    expect(again.text).not.toContain("handOver");
  });
});

describe("a read of a lost hand-over", () => {
  it("holds no secret, marks the item as one that hands a key over, and is never cached", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(LOST);
    vi.spyOn(requests, "get").mockResolvedValue(LOST);

    const answer = await read();
    const body = JSON.parse(answer.text) as {
      operations: { handsOver?: boolean }[];
      errorCode: string;
    };

    expect(answer.cache).toContain("no-store");
    expect(body.errorCode).toBe("APPROVAL_RUN_INTERRUPTED");
    expect(body.operations[0]?.handsOver).toBe(true);
    expect(answer.text).not.toContain(SECRET);
    expect(answer.text).not.toContain('"key"');
  });
});
