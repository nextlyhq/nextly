/**
 * Core's `approvals.` operations on the run path, with a stand-in for the site's approval
 * requests (the database-backed suite is `api/__tests__/approvals-operations.integration.test.ts`):
 *
 * - run with no sign-in's requests handed (an API key's call, any door that knows no sign-in),
 *   each is refused before it is planned, its rules asked or a request read: never run unscoped;
 * - the requests are held to the family the door hands, whatever the input says: the input can't
 *   name one, and every read and withdrawal is asked for that family;
 * - a plan of `approvals reject` reads the request and never withdraws it; the run does;
 * - `approvals list` answers `{ items, meta }` and pages with a cursor, to a last page with none;
 * - on this machine they are refused naming the door, before anything is read;
 * - only core's own `approvals.` operations may be handed the requests: the list refuses any
 *   other declaring it, and the access step refuses one that reached it another way.
 *
 * What separates a correct path from a plausible broken one: an operation run with an empty or
 * missing scope (it would answer nothing, or everything), a family taken from the input, a dry
 * run that withdraws, a list that never offers a next page or offers one past the end, and trust
 * granted by the declaration alone.
 */
import { describe, expect, it, vi } from "vitest";

import { CliError } from "../../cli/errors/cli-error";
import type { ApprovalRequestRow } from "../../domains/agent-access/approvals/types";
import { NextlyError } from "../../errors/nextly-error";
import { APPROVALS_OPERATIONS } from "../core/approvals";
import { assembleOperationList } from "../list";
import { accessFor } from "../run/access";
import type { ApprovalDecider } from "../run/approval";
import type {
  OperationApprovalsDependency,
  OperationRunOutcome,
  RunCaller,
} from "../run/request";

import { readOperation } from "./fixtures";
import { NO_ROWS } from "./run-fixtures";

const SITE = "https://example.com";
const FAMILY = "family-ada";

const ADA: RunCaller = {
  kind: "person",
  person: { id: "ada", name: "Ada" },
  holds: () => Promise.resolve(true),
  isSuperAdmin: () => Promise.resolve(true),
};

/** Rules that let every run go ahead, so only the path itself refuses. */
function letsAll() {
  return {
    decide: vi.fn(() => Promise.resolve({ kind: "run" as const })),
  } satisfies ApprovalDecider;
}

/** A waiting request made an hour from its end, as the store reads it. */
function rowOf(id: string): ApprovalRequestRow {
  const now = Date.now();
  return {
    id,
    state: "waiting",
    personId: "ada",
    callerKind: "agent-pass",
    credentialId: "pass-1",
    credentialFamilyId: FAMILY,
    agentName: "Build agent",
    door: "site",
    machine: null,
    environment: "production",
    items: [
      {
        operation: "posts.purge",
        command: ["posts", "purge"],
        input: { older: "2025-01-01" },
        planId: "plan-1",
        fingerprint: "sha256:1",
        level: "critical",
        cannotBeUndone: true,
        group: null,
        steps: ["Purge 3 posts"],
        summary: null,
      },
    ],
    summary: {
      title: "Purge 3 posts",
      detail: null,
      counts: [],
      cannotBeUndone: true,
    },
    dedupeKey: null,
    runId: null,
    createdAt: now,
    endsAt: now + 60 * 60 * 1000,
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
    updatedAt: now,
  };
}

/** A family's requests, `total` of them, as the store answers each part it is asked for. */
function storeOf(total: number) {
  const all = Array.from({ length: total }, (_, at) => rowOf(`r${at + 1}`));
  return {
    listForFamily: vi.fn(
      (_family: string, page: { limit: number; offset: number }) =>
        Promise.resolve({
          rows: all.slice(page.offset, page.offset + page.limit),
          total,
        })
    ),
    getForFamily: vi.fn((id: string) => Promise.resolve(rowOf(id))),
    peekForFamily: vi.fn((id: string) => Promise.resolve(rowOf(id))),
    withdraw: vi.fn((id: string) =>
      Promise.resolve({ ...rowOf(id), state: "withdrawn" as const })
    ),
  } satisfies OperationApprovalsDependency["requests"];
}

async function listOf() {
  return assembleOperationList({ core: APPROVALS_OPERATIONS });
}

function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

describe("an approvals operation with no sign-in's requests to hold it to", () => {
  it.each(["approvals.list", "approvals.get", "approvals.reject"])(
    "refuses %s before it is planned or anything is read; handed them, it runs (control)",
    async operation => {
      const list = await listOf();
      const requests = storeOf(1);
      const approval = letsAll();
      const ask = (approvals?: OperationApprovalsDependency) =>
        list.run(
          {
            operation,
            input: operation === "approvals.list" ? {} : { id: "r1" },
            door: "site",
            caller: ADA,
          },
          {
            activity: NO_ROWS,
            approval,
            ...(approvals === undefined ? {} : { approvals }),
          }
        );

      const unscoped = await ask();
      expect(unscoped).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(unscoped)).toBe("APPROVAL_REQUESTS_NEED_SIGN_IN");
      expect(String((unscoped.error as CliError).message)).toContain(
        `nextly ${operation.replace(".", " ")}`
      );
      expect(approval.decide).not.toHaveBeenCalled();
      expect(requests.listForFamily).not.toHaveBeenCalled();
      expect(requests.getForFamily).not.toHaveBeenCalled();
      expect(requests.peekForFamily).not.toHaveBeenCalled();
      expect(requests.withdraw).not.toHaveBeenCalled();

      const scoped = await ask({ requests, familyId: FAMILY, origin: SITE });
      expect(scoped).toMatchObject({ status: "done", exitCode: 0 });
    }
  );
});

describe("the requests an approvals operation reads", () => {
  it("are the family's the door hands, whatever the input says, and read as the caller's view", async () => {
    const list = await listOf();
    const requests = storeOf(1);
    const deps = {
      activity: NO_ROWS,
      approval: letsAll(),
      approvals: { requests, familyId: FAMILY, origin: SITE },
    };

    // The input can't name a family: the schema refuses one, before anything is read.
    const named = await list.run(
      {
        operation: "approvals.get",
        input: { id: "r1", familyId: "family-ed" },
        door: "site",
        caller: ADA,
      },
      deps
    );
    expect(named.status).toBe("invalid");
    expect(requests.getForFamily).not.toHaveBeenCalled();

    const read = await list.run(
      {
        operation: "approvals.get",
        input: { id: "r1" },
        door: "site",
        caller: ADA,
      },
      deps
    );
    // A run reads the request settled, as the caller's route does.
    expect(requests.getForFamily).toHaveBeenCalledWith("r1", {
      familyId: FAMILY,
    });
    expect(requests.peekForFamily).not.toHaveBeenCalled();
    expect(read.result).toMatchObject({
      id: "r1",
      state: "waiting",
      link: `${SITE}/admin/approvals/r1`,
      agent: "Build agent",
    });
    // Never the inputs the request holds.
    expect(JSON.stringify(read.result)).not.toContain("2025-01-01");

    await list.run(
      { operation: "approvals.list", input: {}, door: "site", caller: ADA },
      deps
    );
    // A run reads the list settled too.
    expect(requests.listForFamily).toHaveBeenCalledWith(FAMILY, {
      limit: 20,
      offset: 0,
    });
  });

  it("answers a request the store finds not the caller's as not found", async () => {
    const list = await listOf();
    const requests = {
      ...storeOf(0),
      getForFamily: vi.fn(() =>
        Promise.reject(NextlyError.notFound({ logContext: {} }))
      ),
    };
    const outcome = await list.run(
      {
        operation: "approvals.get",
        input: { id: "theirs" },
        door: "site",
        caller: ADA,
      },
      {
        activity: NO_ROWS,
        approval: letsAll(),
        approvals: { requests, familyId: FAMILY, origin: SITE },
      }
    );
    expect(outcome.status).toBe("failed");
    expect(NextlyError.is(outcome.error) && outcome.error.code).toBe(
      "NOT_FOUND"
    );
  });
});

describe("approvals reject", () => {
  it("reads the request in its plan and never withdraws it there; the run withdraws it (control)", async () => {
    const list = await listOf();
    const requests = storeOf(1);
    const ask = (dryRun: boolean) =>
      list.run(
        {
          operation: "approvals.reject",
          input: { id: "r1" },
          door: "site",
          caller: ADA,
          ...(dryRun ? { dryRun: true } : {}),
        },
        {
          activity: NO_ROWS,
          approval: letsAll(),
          approvals: { requests, familyId: FAMILY, origin: SITE },
        }
      );

    const planned = await ask(true);
    expect(planned.status).toBe("planned");
    expect(planned.plan?.steps).toEqual([
      "Withdraw approval request r1 (Purge 3 posts), which is waiting, so it never runs.",
    ]);
    expect(planned.plan?.level).toBe("draft");
    // The plan reads the request as stored, settling nothing.
    expect(requests.peekForFamily).toHaveBeenCalledTimes(1);
    expect(requests.getForFamily).not.toHaveBeenCalled();
    expect(requests.withdraw).not.toHaveBeenCalled();

    const ran = await ask(false);
    expect(ran.status).toBe("done");
    expect(requests.withdraw).toHaveBeenCalledWith("r1", { familyId: FAMILY });
    expect(ran.result).toMatchObject({ id: "r1", state: "withdrawn" });
  });

  it("refuses a withdrawal asked for while planning, should a plan ask for one", async () => {
    const reject = APPROVALS_OPERATIONS.find(
      op => op.id === "approvals.reject"
    );
    if (reject === undefined) throw new Error("approvals.reject is missing");
    const withdrawing = {
      ...reject,
      plan: async (
        context: Parameters<NonNullable<typeof reject.plan>>[0],
        input: unknown
      ) => {
        await context.approvals?.withdraw((input as { id: string }).id);
        return { steps: ["Withdraw it"], triggers: [], target: {} };
      },
    };
    const list = await assembleOperationList({ core: [withdrawing] });
    const requests = storeOf(1);
    const planned = await list.run(
      {
        operation: "approvals.reject",
        input: { id: "r1" },
        door: "site",
        caller: ADA,
        dryRun: true,
      },
      {
        activity: NO_ROWS,
        approval: letsAll(),
        approvals: { requests, familyId: FAMILY, origin: SITE },
      }
    );
    expect(planned).toMatchObject({ status: "failed", exitCode: 1 });
    expect(requests.withdraw).not.toHaveBeenCalled();
  });
});

describe("approvals list", () => {
  it("answers { items, meta } and pages with a cursor to a last page that offers none", async () => {
    const list = await listOf();
    const requests = storeOf(5);
    const page = async (after?: string) => {
      const outcome = await list.run(
        {
          operation: "approvals.list",
          input: { limit: 2, ...(after === undefined ? {} : { after }) },
          door: "site",
          caller: ADA,
        },
        {
          activity: NO_ROWS,
          approval: letsAll(),
          approvals: { requests, familyId: FAMILY, origin: SITE },
        }
      );
      expect(outcome.status).toBe("done");
      return outcome.result as {
        items: { id: string }[];
        meta: {
          limit: number;
          next: string | null;
          total: number;
          truncated: boolean;
        };
      };
    };

    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const result = await page(after);
      pages += 1;
      expect(result.meta).toMatchObject({
        limit: 2,
        total: 5,
        truncated: false,
      });
      seen.push(...result.items.map(item => item.id));
      after = result.meta.next ?? undefined;
    } while (after !== undefined && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(["r1", "r2", "r3", "r4", "r5"]);

    // A cursor this list never gave is refused as bad input.
    const forged = await list.run(
      {
        operation: "approvals.list",
        input: { after: "not-a-cursor" },
        door: "site",
        caller: ADA,
      },
      {
        activity: NO_ROWS,
        approval: letsAll(),
        approvals: { requests, familyId: FAMILY, origin: SITE },
      }
    );
    expect(forged.status).toBe("invalid");
  });
});

describe("the doors the approvals operations run on", () => {
  it("are the site's alone: on this machine each is refused naming the door, before anything is read", async () => {
    const list = await listOf();
    for (const op of list.operations) {
      expect(op.doors, op.id).toEqual(["site"]);
    }
    const requests = storeOf(1);
    const outcome = await list.run(
      { operation: "approvals.list", input: {}, door: "local", caller: ADA },
      {
        activity: NO_ROWS,
        approval: letsAll(),
        approvals: { requests, familyId: FAMILY, origin: SITE },
      }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_DOOR_REFUSED");
    expect(requests.listForFamily).not.toHaveBeenCalled();
  });
});

describe("who may be handed the caller's approval requests", () => {
  const peek = readOperation({
    id: "posts.peek-approvals",
    command: ["posts", "peek-approvals"],
    doors: ["site"],
    permission: {
      kind: "own-approval-requests",
      reason: "Reads the caller's approval requests.",
    },
  });

  it("refuses, when the list is assembled, any operation but core's own approvals operations", async () => {
    await expect(assembleOperationList({ core: [peek] })).rejects.toThrow(
      /own-approval-requests/
    );
  });

  it("refuses one at the access step too, should it reach the run path another way; core's own is let through (control)", async () => {
    const refused = await accessFor(peek, "site", ADA);
    expect(
      refused.kind === "refused" && refused.error instanceof CliError
        ? refused.error.code
        : undefined
    ).toBe("OPERATION_NOT_TRUSTED");

    const own = await accessFor(
      { ...peek, id: "approvals.peek", command: ["approvals", "peek"] },
      "site",
      ADA
    );
    expect(own).toEqual({
      kind: "allowed",
      access: { kind: "person", person: { id: "ada", name: "Ada" } },
    });
  });
});
