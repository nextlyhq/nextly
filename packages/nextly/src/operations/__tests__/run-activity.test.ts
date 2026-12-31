/**
 * The Activity log's row for a run, without a database:
 * - every door is spelled on the row as rows spell doors, as its
 *   attribution and never as a fact (`local`, `command`, `chat-app`,
 *   `deploy`);
 * - the row keeps only its declared facts: the operation, the plan, the
 *   outcome, the level and, for a run that did not go ahead, the error's
 *   code;
 * - which runs get a row, and what it says: every one that is not a read
 *   and not a dry run, a person asked for, refusals included, with the plan
 *   it was refused on (none before planning) and, for a run out of date,
 *   the fresh plan.
 *
 * The database half (the row written, a failed run's row kept once its
 * write rolled back) is `run-activity.integration.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CliError } from "../../cli/errors/cli-error";
import { ATTRIBUTION_DOORS } from "../../domains/audit/attribution";
import { recordSettingsActivity } from "../../domains/audit/record-settings-activity";
import type { Nextly } from "../../direct-api/nextly";
import { NextlyError } from "../../errors/nextly-error";
import {
  DOORS,
  type Door,
  type OperationDefinition,
  type OperationRunContext,
} from "../definition";
import { assembleOperationList, type OperationList } from "../list";
import {
  ATTRIBUTION_DOOR_OF,
  OPERATION_RUN_ACTIVITY_COLLECTION,
  SITE_ACTIVITY_LOG,
  type OperationRunRow,
} from "../run/activity";
import type { OperationRunOutcome, RunCaller } from "../run/request";

import { writeOperation } from "./fixtures";
import {
  coreFixtures,
  DEPLOYMENT,
  newWorld,
  NO_ONE,
  personCaller,
  recordingRules,
  rowsKept,
  runFixtures,
  spiesOf,
  type RunFixtures,
  type RunWorld,
} from "./run-fixtures";

vi.mock("../../domains/audit/record-settings-activity", () => ({
  recordSettingsActivity: vi.fn(() => Promise.resolve()),
}));

/** Each door as the rows spell it, written out here rather than read from the code. */
const SPELLED: Readonly<Record<Door, string>> = {
  local: "local",
  deploy: "deploy",
  site: "command",
  chat: "chat-app",
};

const EVERYTHING = [
  "read-posts",
  "create-posts",
  "publish-posts",
  "delete-posts",
  "update-posts",
];

/** One run's row, with each value a test can tell apart. */
function rowAt(door: Door, extra: Partial<OperationRunRow> = {}) {
  return {
    operation: { id: "posts.publish", command: ["posts", "publish"] },
    door,
    person: { id: "user-1", name: "Ed Editor" },
    plan: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
    outcome: "done",
    level: "change",
    reason: null,
    ...extra,
  } satisfies OperationRunRow;
}

describe("the row the Activity log is handed", () => {
  beforeEach(() => vi.mocked(recordSettingsActivity).mockClear());

  it("covers every door the list knows, each spelled as rows spell it", () => {
    // The population: the four doors, so a door added later is held here.
    expect([...DOORS].sort()).toEqual(Object.keys(SPELLED).sort());
    for (const door of DOORS) {
      expect(ATTRIBUTION_DOOR_OF[door], door).toBe(SPELLED[door]);
      expect(ATTRIBUTION_DOORS, door).toContain(ATTRIBUTION_DOOR_OF[door]);
    }
  });

  it.each(DOORS)(
    "writes a run through the %s door with its door as the row's attribution, not as a fact",
    async door => {
      await SITE_ACTIVITY_LOG.record(rowAt(door));
      const [input, options] =
        vi.mocked(recordSettingsActivity).mock.calls[0] ?? [];
      expect(input?.actor?.attribution).toEqual({ door: SPELLED[door] });
      expect(input?.metadata).not.toHaveProperty("door");
      expect(options).toBeUndefined();
    }
  );

  it("keeps the operation, plan, outcome, level and reason, and names the person", async () => {
    await SITE_ACTIVITY_LOG.record(
      rowAt("local", {
        outcome: "refused",
        plan: null,
        reason: "ACTING_PERSON_NOT_PERMITTED",
      })
    );
    const [input] = vi.mocked(recordSettingsActivity).mock.calls[0] ?? [];
    expect(input).toMatchObject({
      action: "run",
      collection: OPERATION_RUN_ACTIVITY_COLLECTION,
      entityId: "posts.publish",
      entityTitle: "posts publish",
      actor: { type: "user", id: "user-1" },
      required: true,
    });
    expect(input?.metadata).toEqual({
      operation: "posts.publish",
      plan: null,
      outcome: "refused",
      level: "change",
      reason: "ACTING_PERSON_NOT_PERMITTED",
    });
  });

  it("leaves the reason out of a row that went ahead", async () => {
    await SITE_ACTIVITY_LOG.record(rowAt("site"));
    const [input] = vi.mocked(recordSettingsActivity).mock.calls[0] ?? [];
    expect(Object.keys(input?.metadata ?? {}).sort()).toEqual([
      "level",
      "operation",
      "outcome",
      "plan",
    ]);
  });
});

let world: RunWorld;
let fixtures: RunFixtures;
let list: OperationList;

beforeEach(async () => {
  world = newWorld();
  fixtures = runFixtures(world);
  list = await assembleOperationList({ core: coreFixtures(fixtures) });
});

/** The code of the CLI error `outcome` ended with. */
function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/** A run through the local door, its rows kept. */
async function run(
  operation: string,
  input: unknown,
  caller: RunCaller,
  extra: {
    dryRun?: boolean;
    boundTo?: { planId: string; fingerprint: string };
    rules?: ReturnType<typeof recordingRules>;
  } = {}
) {
  const activity = rowsKept();
  const { rules = recordingRules(world), ...rest } = extra;
  const outcome = await list.run(
    { operation, input, door: "local", caller, ...rest },
    { activity, approval: rules }
  );
  return { outcome, rows: activity.rows };
}

describe("which runs get a row", () => {
  it("records a draft write that ran: the operation, its plan, done, its level", async () => {
    const { outcome, rows } = await run(
      "posts.create",
      { title: "Spring" },
      personCaller(world, EVERYTHING)
    );
    expect(outcome.status).toBe("done");
    expect(rows).toEqual([
      {
        operation: { id: "posts.create", command: ["posts", "create"] },
        door: "local",
        person: { id: "user-1", name: "Ed Editor" },
        plan: outcome.plan?.id,
        outcome: "done",
        level: "draft",
        reason: null,
      },
    ]);
  });

  it("records a refusal of the permission with no plan, and the refusal's code", async () => {
    const { outcome, rows } = await run(
      "posts.publish",
      { id: "128" },
      personCaller(world, ["read-posts"])
    );
    expect(outcome.status).toBe("refused");
    expect(spiesOf(fixtures.publish).plan).not.toHaveBeenCalled();
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "refused",
        plan: null,
        level: "change",
        reason: codeOf(outcome),
      }),
    ]);
    expect(rows[0]?.reason).toEqual(expect.any(String));
  });

  it("records input that does not parse as a refusal, with no plan", async () => {
    const { outcome, rows } = await run(
      "posts.create",
      { title: 7 },
      personCaller(world, EVERYTHING)
    );
    expect(outcome.status).toBe("invalid");
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "refused",
        plan: null,
        reason: expect.any(String),
      }),
    ]);
  });

  it("records a refusal by the rules with the plan it was refused on", async () => {
    const refusal = new CliError("APPROVALS_NOT_AVAILABLE", {
      what: "Refused.",
      why: "The rules said no.",
      next: "Ask someone.",
    });
    const rules = recordingRules(world, { kind: "refuse", error: refusal });
    const { outcome, rows } = await run(
      "posts.publish",
      { id: "128" },
      personCaller(world, EVERYTHING),
      { rules }
    );
    expect(outcome).toMatchObject({ status: "refused" });
    // The caller is shown no plan; the row still names the one refused.
    expect(outcome.plan).toBeUndefined();
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "refused",
        plan: expect.any(String),
        reason: "APPROVALS_NOT_AVAILABLE",
      }),
    ]);
  });

  it("records a held run with its plan, the request it waits in, and no reason", async () => {
    const approval = {
      id: "apr_1",
      link: "https://example.com/admin/approvals/apr_1",
      expiresAt: "2026-12-08T12:00:00.000Z",
      state: "waiting",
    } as const;
    const { outcome, rows } = await run(
      "posts.publish",
      { id: "128" },
      personCaller(world, EVERYTHING),
      { rules: recordingRules(world, { kind: "hold", approval }) }
    );
    expect(outcome.status).toBe("held");
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "held",
        plan: outcome.plan?.id,
        reason: null,
        // The row leads to the request a person decides.
        request: "apr_1",
      }),
    ]);
  });

  it("records a failed run with the error's code, never its text", async () => {
    spiesOf(fixtures.create).run.mockRejectedValueOnce(
      Object.assign(new Error("disk full at /var/secret-path"), {
        code: "DISK_FULL",
      })
    );
    const { outcome, rows } = await run(
      "posts.create",
      { title: "Spring" },
      personCaller(world, EVERYTHING)
    );
    expect(outcome.status).toBe("failed");
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "failed",
        plan: outcome.plan?.id,
        reason: "DISK_FULL",
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain("secret-path");
  });

  it("records a bound run whose target changed as out of date, with the fresh plan's ID", async () => {
    const ed = personCaller(world, EVERYTHING);
    const planned = await run("posts.publish", { id: "128" }, ed, {
      dryRun: true,
    });
    const first = planned.outcome.plan;
    if (first === undefined) throw new Error("no plan");
    world.posts.set("128", { status: "draft", title: "Spring menu, edited" });
    const { outcome, rows } = await run("posts.publish", { id: "128" }, ed, {
      boundTo: { planId: first.id, fingerprint: first.fingerprint },
    });
    expect(codeOf(outcome)).toBe("OPERATION_PLAN_CHANGED");
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "out-of-date",
        plan: outcome.plan?.id,
        reason: "OPERATION_PLAN_CHANGED",
      }),
    ]);
    expect(rows[0]?.plan).not.toBe(first.id);
  });

  it("records a bound run out of date even where the rules then withhold the fresh plan", async () => {
    const ed = personCaller(world, EVERYTHING);
    const planned = await run("posts.publish", { id: "128" }, ed, {
      dryRun: true,
    });
    const first = planned.outcome.plan;
    if (first === undefined) throw new Error("no plan");
    world.posts.set("128", { status: "draft", title: "Spring menu, edited" });
    const refusal = new CliError("APPROVALS_NOT_AVAILABLE", {
      what: "Refused.",
      why: "The rules said no.",
      next: "Ask someone.",
    });
    const { outcome, rows } = await run("posts.publish", { id: "128" }, ed, {
      boundTo: { planId: first.id, fingerprint: first.fingerprint },
      rules: recordingRules(world, { kind: "refuse", error: refusal }),
    });
    expect(outcome.plan).toBeUndefined();
    expect(rows).toEqual([
      expect.objectContaining({
        outcome: "out-of-date",
        plan: expect.any(String),
      }),
    ]);
    expect(rows[0]?.plan).not.toBe(first.id);
  });

  it("records the level the run was raised to, not the declared one", async () => {
    const ids = Array.from({ length: 26 }, (_, i) => String(i));
    const { rows } = await run(
      "posts.update",
      { ids },
      personCaller(world, EVERYTHING)
    );
    expect(rows).toEqual([expect.objectContaining({ level: "change" })]);
  });

  it("gives a read no row, whether it ran or was refused", async () => {
    const ran = await run("posts.list", {}, personCaller(world, EVERYTHING));
    expect(ran.outcome.status).toBe("done");
    expect(ran.rows).toEqual([]);
    const refused = await run("posts.list", {}, personCaller(world, []));
    expect(refused.outcome.status).toBe("refused");
    expect(refused.rows).toEqual([]);
  });

  it("gives a dry run no row, whether it was planned or refused", async () => {
    const planned = await run(
      "posts.create",
      { title: "Spring" },
      personCaller(world, EVERYTHING),
      { dryRun: true }
    );
    expect(planned.outcome.status).toBe("planned");
    expect(planned.rows).toEqual([]);
    const refused = await run(
      "posts.create",
      { title: "Spring" },
      personCaller(world, []),
      { dryRun: true }
    );
    expect(refused.outcome.status).toBe("refused");
    expect(refused.rows).toEqual([]);
  });

  it("gives project work, and a run nobody or a deployment asked for, no row", async () => {
    const project = await run(
      "types.generate",
      {},
      personCaller(world, EVERYTHING)
    );
    expect(project.outcome.status).toBe("done");
    expect(project.rows).toEqual([]);
    const byNoOne = await run("migrate", {}, NO_ONE);
    expect(byNoOne.outcome.status).toBe("done");
    expect(byNoOne.rows).toEqual([]);
    // The deployment's own door refuses it here; still no row.
    const byDeployment = await run("migrate", {}, DEPLOYMENT);
    expect(byDeployment.rows).toEqual([]);
  });

  it("keeps the outcome when the row can't be written", async () => {
    const outcome = await list.run(
      {
        operation: "posts.create",
        input: { title: "Spring" },
        door: "local",
        caller: personCaller(world, EVERYTHING),
      },
      {
        activity: { record: () => Promise.reject(new Error("log down")) },
        approval: recordingRules(world),
      }
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
  });
});

describe("a run that wrote, then stopped at a changed target", () => {
  /**
   * Declared a read, raised to a change while its post is a draft. Its run
   * publishes the post and then saves it with the version the plan read,
   * which the service refuses as stale: planned again, the post is no
   * longer a draft, so the fresh plan is a read.
   */
  function stoppedAfterWriting(): {
    op: OperationDefinition;
    site: { forAccess: () => { nextly: Nextly } };
  } {
    const post = { status: "draft", rev: "1" };
    const op = writeOperation({
      id: "posts.settle",
      command: ["posts", "settle"],
      level: "read",
      input: z.object({}),
      examples: [{ summary: "Settle", input: {} }],
      raise: [
        {
          when: "the post is a draft",
          level: "change",
          applies: ({ target }) => target?.status === "draft",
        },
      ],
      permission: { kind: "permission", name: "update-posts" },
      plan: () =>
        Promise.resolve({
          steps: ["Settle the post"],
          triggers: [],
          target: { status: post.status },
          version: { collection: "posts", id: "128", rev: post.rev },
        }),
      run: async (context: OperationRunContext) => {
        // Written first: the post is published, and its version moves on.
        post.status = "published";
        post.rev = "2";
        if (context.site === null) throw new Error("no site handle");
        return context.site.nextly.update({
          collection: "posts",
          id: "128",
          data: { title: "Settled" },
        });
      },
    });
    const site = {
      forAccess: () => ({
        nextly: {
          update: (args: { data?: { _rev?: unknown } }) =>
            args.data?._rev !== undefined && args.data._rev !== post.rev
              ? Promise.reject(
                  new NextlyError({
                    code: "STALE_VERSION",
                    publicMessage: "This entry changed since it was read.",
                  })
                )
              : Promise.resolve({ item: { id: "128" } }),
        } as unknown as Nextly,
      }),
    };
    return { op, site };
  }

  it("is recorded at the level it ran at, though its fresh plan reads lower", async () => {
    const { op, site } = stoppedAfterWriting();
    const settled = await assembleOperationList({ core: [op] });
    const activity = rowsKept();
    const outcome = await settled.run(
      {
        operation: op.id,
        input: {},
        door: "local",
        caller: personCaller(world, EVERYTHING),
      },
      { activity, approval: recordingRules(world), site }
    );
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    // The instrument: the fresh plan the refusal returns is a read.
    expect(outcome.plan?.level).toBe("read");
    expect(activity.rows).toEqual([
      expect.objectContaining({
        outcome: "out-of-date",
        level: "change",
        plan: outcome.plan?.id,
      }),
    ]);
  });
});
