/**
 * `nextly api-keys request`, through the one run path, over a stand-in for the person's keys.
 *
 * What separates a correct operation from a plausible broken one:
 * - its plan names the key's rights in full and says when it has full access, and carries no
 *   date worked out from now (steps are in the fingerprint, so a run approved the next day must
 *   still match): the same request planned on two days plans the same steps;
 * - a database without the agent mark is told to run `nextly migrate` while planning, before any
 *   key is made;
 * - the input takes no mark, no owner and no unlimited term, and a key's term is 30 days unless
 *   asked;
 * - the run's result names the key and its holder and never holds the key, which goes only through
 *   the hand-over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { NO_ROWS, personCaller, newWorld } from "../../__tests__/run-fixtures";
import type {
  OperationApiKeysContext,
  OperationApiKeyToMake,
} from "../../definition";
import { assembleOperationList, type OperationList } from "../../list";
import type {
  OperationRunOutcome,
  OperationRunRequest,
} from "../../run/request";
import { API_KEYS_OPERATIONS } from "../api-keys";

const SECRET = "nx_live_abcdefgh_ThisIsTheSecretPartOfTheKey000000000";

let list: OperationList;
let made: OperationApiKeyToMake[];
let markStored: boolean;

function keys(): OperationApiKeysContext {
  return {
    grants: shape =>
      Promise.resolve(
        shape.tokenType === "read-only"
          ? ["read-posts"]
          : ["create-posts", "delete-users", "read-posts"]
      ),
    agentMarkStored: () => Promise.resolve(markStored),
    make: key => {
      made.push(key);
      return Promise.resolve({
        id: "key-1",
        name: key.name,
        prefix: "nx_live_abcdefgh",
        expiresAt: "2027-01-21T10:00:00.000Z",
        key: SECRET,
      });
    },
  };
}

/** A run of the request as Sara, as an approved request's page decision runs it unless told. */
function run(
  input: unknown,
  more: Partial<OperationRunRequest> = {}
): Promise<OperationRunOutcome> {
  return list.run(
    {
      operation: "api-keys.request",
      input,
      door: "site",
      caller: personCaller(newWorld(), ["create-api-keys"], {
        name: "Sara Malik",
      }),
      approvedRun: { requestId: "r-1", via: "page-decision" },
      ...more,
    },
    {
      approval: { decide: () => Promise.resolve({ kind: "run" }) },
      activity: NO_ROWS,
      apiKeys: keys(),
    }
  );
}

beforeEach(async () => {
  list = await assembleOperationList({ core: [...API_KEYS_OPERATIONS] });
  made = [];
  markStored = true;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the plan of a key request", () => {
  it("names a full-access key's rights in full, says it has full access, and the person who holds it", async () => {
    const planned = await run(
      { name: "Deploy bot", tokenType: "full-access" },
      { dryRun: true }
    );

    expect(planned.status).toBe("planned");
    expect(planned.plan?.steps).toEqual([
      'Make an API key "Deploy bot" for Sara Malik, marked as an agent\'s key, ending 30 days after it is made.',
      "FULL ACCESS: it may do everything Sara Malik may do, now and as their rights change: create-posts, delete-users, read-posts (3 permissions).",
      "Sara Malik sees the key once, on the approval page, and adds it where the agent runs.",
    ]);
    expect(planned.plan?.summary).toMatchObject({
      action: "Make",
      count: 1,
      detail: '"Deploy bot", with full access',
    });
    expect(made).toEqual([]);
  });

  it("plans the same steps and fingerprint on another day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T23:59:00.000Z"));
    const today = await run(
      { name: "Deploy bot", tokenType: "read-only", expiresIn: "7d" },
      { dryRun: true }
    );
    vi.setSystemTime(new Date("2026-12-22T00:01:00.000Z"));
    const tomorrow = await run(
      { name: "Deploy bot", tokenType: "read-only", expiresIn: "7d" },
      { dryRun: true }
    );

    expect(today.plan?.steps[0]).toContain("ending 7 days after it is made");
    expect(tomorrow.plan?.fingerprint).toBe(today.plan?.fingerprint);
  });

  it("tells a database without the agent mark to run nextly migrate, and makes nothing", async () => {
    markStored = false;
    const outcome = await run({ name: "Deploy bot", tokenType: "read-only" });

    expect(outcome.status).toBe("failed");
    expect(NextlyError.is(outcome.error) && outcome.error.code).toBe(
      "API_KEY_AGENT_MARK_NOT_MIGRATED"
    );
    expect(
      NextlyError.is(outcome.error) && outcome.error.publicMessage
    ).toContain("nextly migrate");
    expect(made).toEqual([]);
  });
});

describe("the input of a key request", () => {
  it.each([
    ["marks the key itself", { forAgent: false }],
    ["names an owner", { userId: "someone-else" }],
    ["asks for a key that never ends", { expiresIn: "unlimited" }],
  ])("is refused where it %s", async (_case, extra) => {
    const outcome = await run({
      name: "Deploy bot",
      tokenType: "read-only",
      ...extra,
    });

    expect(outcome.status).toBe("invalid");
    expect(made).toEqual([]);
  });
});

describe("the run of a key request", () => {
  it("makes the key for 30 days unless asked, hands it over, and answers only its id, prefix, name and holder", async () => {
    const outcome = await run({ name: "Deploy bot", tokenType: "read-only" });

    expect(outcome.status).toBe("done");
    expect(made).toEqual([
      {
        name: "Deploy bot",
        description: null,
        tokenType: "read-only",
        roleId: null,
        expiresIn: "30d",
      },
    ]);
    expect(outcome.result).toEqual({
      id: "key-1",
      prefix: "nx_live_abcdefgh",
      name: "Deploy bot",
      holder: "Sara Malik",
    });
    expect(outcome.handOver).toEqual({ key: SECRET });
    expect(JSON.stringify(outcome.result)).not.toContain(SECRET);
  });
});
