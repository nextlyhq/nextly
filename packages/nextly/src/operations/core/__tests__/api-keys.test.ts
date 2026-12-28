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
 *   the hand-over;
 * - a call the door hands no person's keys (an API key's) is refused before any plan, not failed
 *   inside it; and a run with nowhere to hand the key over names its request in the log.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliError } from "../../../cli/errors/cli-error";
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

  it("names the approved request in the log of a run with nowhere to hand the key over, and makes none", async () => {
    const request = API_KEYS_OPERATIONS.find(
      op => op.id === "api-keys.request"
    );
    if (request === undefined) throw new Error("api-keys.request is listed");
    // The operation's own code, given no hand-over, as a run path that forgot it would call it.
    const thrown = await request
      .run(
        {
          door: "site",
          access: {
            kind: "person",
            person: { id: "user-1", name: "Sara Malik" },
          },
          site: null,
          apiKeys: keys(),
          plan: null,
          approvedRequestId: "r-1",
        },
        { name: "Deploy bot", tokenType: "read-only" }
      )
      .then(
        () => undefined,
        (error: unknown) => error
      );

    expect(NextlyError.is(thrown) && thrown.code).toBe("INTERNAL_ERROR");
    expect(NextlyError.is(thrown) && thrown.logContext).toMatchObject({
      reason: "api-keys-operation-without-hand-over",
      requestId: "r-1",
    });
    // The public words stay the generic ones, naming nothing of the request.
    expect(NextlyError.is(thrown) && thrown.publicMessage).not.toContain("r-1");
    expect(made).toEqual([]);
  });
});

/**
 * A call that comes with an API key, an agent's or not: the door hands it no person's keys, so
 * the run path refuses it before anything is planned, under the code that says only a sign-in
 * and its agent passes ask. What separates this from a plausible broken run path: one that plans
 * first fails inside the plan, asking for keys it was never handed (a 500 at the door).
 */
describe("a key request that comes with an API key", () => {
  it("is refused before anything is planned, saying who may ask", async () => {
    const outcome = await list.run(
      {
        operation: "api-keys.request",
        input: { name: "Deploy bot", tokenType: "full-access" },
        door: "site",
        caller: personCaller(newWorld(), ["create-api-keys"], {
          name: "Sara Malik",
        }),
      },
      {
        approval: { decide: () => Promise.resolve({ kind: "run" }) },
        activity: NO_ROWS,
        // An API key's call: the door hands no person's keys.
      }
    );

    expect(outcome.status).toBe("refused");
    expect(outcome.error).toBeInstanceOf(CliError);
    expect((outcome.error as CliError).code).toBe(
      "APPROVAL_REQUESTS_NEED_SIGN_IN"
    );
    expect(outcome.plan).toBeUndefined();
    expect(made).toEqual([]);
  });
});
