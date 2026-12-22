/**
 * The run path's two marks for an act an agent asks for and a person makes on the approval page:
 * page-only (`pageOnly`) and hands a secret over (`handsOver`).
 *
 * What separates a correct path from a plausible broken one:
 * - page-only is a precondition, not a strip afterwards: with rules that answer "run", a run that
 *   is not an approved request's page decision is refused before the operation's own code is
 *   called (a path that checked afterwards would have made the key), a data run's included,
 *   while a page decision's run goes ahead (the control that tells a check from one that always
 *   refuses) and a dry run still answers its plan;
 * - the secret leaves the run only in `outcome.handOver`, never in `result`, only on a run that is
 *   done (a failure after the hand-over carries none), and only an operation that declares
 *   `handsOver` is given the sink and the person's keys at all;
 * - a plan reads what a key would do and can never make one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CliError } from "../../cli/errors/cli-error";
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationApiKeysContext,
  OperationContext,
  OperationDefinition,
  OperationRunContext,
} from "../definition";
import { assembleOperationList, type OperationList } from "../list";
import type {
  OperationRunDependencies,
  OperationRunOutcome,
  OperationRunRequest,
} from "../run/request";

import { writeOperation } from "./fixtures";
import {
  newWorld,
  NO_ROWS,
  personCaller,
  recordingRules,
  type RunWorld,
} from "./run-fixtures";

const SECRET = "nx_live_abcdefgh_ThisIsTheSecretPartOfTheKey000000000";

let world: RunWorld;
let made: string[];
let keys: OperationApiKeysContext;
let seen: { plan?: OperationContext; run?: OperationRunContext };

/** The person's keys, as a door hands them: each key made is logged. */
function keysOf(): OperationApiKeysContext {
  return {
    grants: vi.fn(() => Promise.resolve(["read-posts"])),
    agentMarkStored: vi.fn(() => Promise.resolve(true)),
    make: vi.fn(key => {
      made.push(key.name);
      return Promise.resolve({
        id: "key-1",
        name: key.name,
        prefix: "nx_live_abcdefgh",
        expiresAt: null,
        key: SECRET,
      });
    }),
  };
}

/** A page-only act that makes a key through the context and hands it over. */
function keyRequest(
  overrides: Partial<OperationDefinition> = {}
): OperationDefinition {
  return writeOperation({
    id: "keys.ask",
    command: ["keys", "ask"],
    level: "critical",
    doors: ["site"],
    input: z.object({ name: z.string() }),
    output: z.object({ id: z.string(), prefix: z.string() }),
    examples: [{ summary: "A key", input: { name: "Deploy bot" } }],
    permission: { kind: "permission", name: "create-api-keys" },
    pageOnly: true,
    handsOver: true,
    plan: async (context: OperationContext) => {
      seen.plan = context;
      await context.apiKeys?.grants({ tokenType: "read-only", roleId: null });
      return { steps: ["Make a key"], triggers: [], target: {} };
    },
    run: async (context: OperationRunContext, input: unknown) => {
      seen.run = context;
      world.log.push("run:keys.ask");
      const key = await context.apiKeys?.make({
        name: (input as { name: string }).name,
        description: null,
        tokenType: "read-only",
        roleId: null,
        expiresIn: "30d",
      });
      context.handOver?.({ key: key?.key ?? "" });
      return { id: key?.id ?? "", prefix: key?.prefix ?? "" };
    },
    ...overrides,
  });
}

async function listOf(...ops: OperationDefinition[]): Promise<OperationList> {
  return assembleOperationList({ core: ops });
}

/** A run of `op` through the site door by a person holding `create-api-keys`. */
function request(
  op: OperationDefinition,
  more: Partial<OperationRunRequest> = {}
): OperationRunRequest {
  return {
    operation: op.id,
    input: { name: "Deploy bot" },
    door: "site",
    caller: personCaller(world, ["create-api-keys"]),
    ...more,
  };
}

/** What the run path is handed: rules that let every run go ahead, and the person's keys. */
function deps(): OperationRunDependencies {
  return {
    approval: recordingRules(world),
    activity: NO_ROWS,
    apiKeys: keys,
  };
}

function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

beforeEach(() => {
  world = newWorld();
  made = [];
  keys = keysOf();
  seen = {};
});

describe("a page-only operation", () => {
  it("is refused before its code runs when the rules let a run go ahead that is no page decision's", async () => {
    const op = keyRequest();
    const outcome = await (await listOf(op)).run(request(op), deps());

    expect(outcome.status).toBe("refused");
    expect(outcome.exitCode).toBe(2);
    expect(codeOf(outcome)).toBe("OPERATION_PAGE_ONLY");
    // Asked of the rules first, and refused before the operation's own code.
    expect(world.log).toContain("decide:keys.ask");
    expect(world.log).not.toContain("run:keys.ask");
    expect(made).toEqual([]);
    expect(outcome.handOver).toBeUndefined();
  });

  it("is refused as a step of a long plan's data run too", async () => {
    const op = keyRequest();
    const outcome = await (
      await listOf(op)
    ).run(
      request(op, { approvedRun: { requestId: "r-1", via: "data-run" } }),
      deps()
    );

    expect(codeOf(outcome)).toBe("OPERATION_PAGE_ONLY");
    expect(made).toEqual([]);
  });

  it("runs as an approved request's run from the page decision (control)", async () => {
    const op = keyRequest();
    const outcome = await (
      await listOf(op)
    ).run(
      request(op, { approvedRun: { requestId: "r-1", via: "page-decision" } }),
      deps()
    );

    expect(outcome.status).toBe("done");
    expect(made).toEqual(["Deploy bot"]);
  });

  it("answers a dry run with its plan and makes nothing", async () => {
    const op = keyRequest();
    const outcome = await (
      await listOf(op)
    ).run(request(op, { dryRun: true }), deps());

    expect(outcome.status).toBe("planned");
    expect(outcome.plan?.steps).toEqual(["Make a key"]);
    expect(made).toEqual([]);
  });
});

describe("a secret a run hands over", () => {
  const fromPage = {
    approvedRun: { requestId: "r-1", via: "page-decision" },
  } as const;

  it("comes back in the outcome's own field, never in the result", async () => {
    const op = keyRequest();
    const outcome = await (await listOf(op)).run(request(op, fromPage), deps());

    expect(outcome.handOver).toEqual({ key: SECRET });
    expect(outcome.result).toEqual({ id: "key-1", prefix: "nx_live_abcdefgh" });
    // Nowhere in what a door or the request store would keep of the outcome.
    const { handOver: _given, ...kept } = outcome;
    expect(JSON.stringify(kept)).not.toContain(SECRET);
  });

  it("is dropped when the run fails after handing it over", async () => {
    const op = keyRequest({
      run: async (context: OperationRunContext) => {
        context.handOver?.({ key: SECRET });
        throw new Error("the save after the key failed");
      },
    });
    const outcome = await (await listOf(op)).run(request(op, fromPage), deps());

    expect(outcome.status).toBe("failed");
    expect(outcome.handOver).toBeUndefined();
  });

  it("is handed over once: a second hand-over fails the run and carries no secret", async () => {
    const op = keyRequest({
      run: async (context: OperationRunContext) => {
        context.handOver?.({ key: SECRET });
        context.handOver?.({ key: `${SECRET}-again` });
        return { id: "key-1", prefix: "nx_live_abcdefgh" };
      },
    });
    const outcome = await (await listOf(op)).run(request(op, fromPage), deps());

    expect(outcome.status).toBe("failed");
    expect(outcome.handOver).toBeUndefined();
    // The failure names the approved request for the operator, in the log alone.
    expect(
      NextlyError.is(outcome.error) && outcome.error.logContext
    ).toMatchObject({
      reason: "operation-handed-over-twice",
      requestId: "r-1",
    });
  });

  it("names its approved request to the operation's own code", async () => {
    const op = keyRequest();
    await (await listOf(op)).run(request(op, fromPage), deps());
    expect(seen.run?.approvedRequestId).toBe("r-1");
  });

  it("can't be handed over, nor a key made, by an operation that does not declare it", async () => {
    // A page-only act that hands nothing over: given neither the sink nor the keys.
    const op = keyRequest({ handsOver: undefined });
    const outcome = await (await listOf(op)).run(request(op, fromPage), deps());

    expect(seen.run?.handOver).toBeUndefined();
    expect(seen.run?.apiKeys).toBeUndefined();
    expect(made).toEqual([]);
    expect(outcome.handOver).toBeUndefined();
  });
});

describe("the person's keys while planning", () => {
  it("read what a key would do and refuse to make one", async () => {
    const op = keyRequest();
    await (await listOf(op)).run(request(op, { dryRun: true }), deps());

    expect(keys.grants).toHaveBeenCalledTimes(1);
    await expect(
      seen.plan?.apiKeys?.make({
        name: "Made while planning",
        description: null,
        tokenType: "read-only",
        roleId: null,
        expiresIn: "30d",
      })
    ).rejects.toThrow();
    expect(made).toEqual([]);
  });
});
