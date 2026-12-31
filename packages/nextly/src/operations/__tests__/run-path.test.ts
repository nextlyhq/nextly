/**
 * The one run path, on fixture operations through every door.
 *
 * What separates a correct path from a plausible broken one, case by case:
 * - order: a path that plans before checking the door or the permission reads
 *   what the person may not read, so each refusal is asserted with the
 *   operation's own code never called, and the order of the steps is read off
 *   the log they write, not assumed;
 * - the permission checked is the operation's own, named in the refusal, and
 *   a refusal exits 2 where bad input exits 1;
 * - access checks are never off except for maintenance on this machine or in a
 *   deploy and for project work, re-checked when the run happens rather than
 *   trusted from the list's assembly;
 * - a dry run returns the plan and never reaches the operation's `run` or the
 *   approval rules;
 * - the approval rules are given the run's level (raised by its input), not
 *   the declared one, and their answer is obeyed: a hold or a refusal runs
 *   nothing;
 * - a run bound to a plan whose target changed runs nothing and returns a
 *   fresh plan, while one whose target did not change runs (the control that
 *   tells a working check from one that always refuses).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CliError } from "../../cli/errors/cli-error";
import { NextlyError } from "../../errors/nextly-error";
import type { Nextly } from "../../direct-api/nextly";
import type {
  Door,
  OperationAccess,
  OperationDefinition,
  OperationRunContext,
} from "../definition";
import { assembleOperationList, type OperationList } from "../list";
import {
  LOCAL_AND_DEPLOY_APPROVALS,
  type ApprovalAnswer,
  type ApprovalQuestion,
} from "../run/approval";
import type { OperationRunOutcome, RunCaller } from "../run/request";
import { runOperation, type RunnableOperation } from "../run/run-operation";

import {
  coreFixtures,
  DEPLOYMENT,
  newWorld,
  NO_ONE,
  personCaller,
  recordingRules,
  runFixtures,
  NO_ROWS,
  spiesOf,
  type RunFixtures,
  type RunWorld,
} from "./run-fixtures";

/** Every permission a fixture needs. */
const ALL_PERMISSIONS = [
  "read-posts",
  "create-posts",
  "publish-posts",
  "delete-posts",
  "update-posts",
];

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** An approval request, as approval rules that hold a run answer with one. */
const APPROVAL = {
  id: "apr_1",
  link: "https://example.com/admin/approvals/apr_1",
  expiresAt: "2026-12-08T12:00:00.000Z",
  state: "waiting",
} as const;

let world: RunWorld;
let fixtures: RunFixtures;
let list: OperationList;

beforeEach(async () => {
  world = newWorld();
  fixtures = runFixtures(world);
  list = await assembleOperationList({
    core: coreFixtures(fixtures),
    plugins: [
      {
        name: "@nextlyhq/plugin-seo",
        operations: [fixtures.report],
        owns: { collections: [], permissions: [] },
      },
    ],
  });
});

/** The code of the CLI error `outcome` ended with. */
function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/** The terminal's sentences of `outcome`'s error. */
function wordsOf(outcome: OperationRunOutcome): string {
  const error = outcome.error;
  if (error instanceof CliError)
    return `${error.what} ${error.why} ${error.next}`;
  return error instanceof Error ? error.message : "";
}

/** Whether `op`'s own code was called at all. */
function touched(op: OperationDefinition): boolean {
  const spies = spiesOf(op);
  return (
    (spies.plan?.mock.calls.length ?? 0) > 0 || spies.run.mock.calls.length > 0
  );
}

describe("a run that goes ahead", () => {
  it("checks the input, the permission, then plans, asks the rules, and runs, in that order", async () => {
    const rules = recordingRules(world);
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: rules }
    );
    expect(outcome).toMatchObject({
      status: "done",
      exitCode: 0,
      result: { id: "128" },
    });
    expect(world.log).toEqual([
      "holds:publish-posts",
      "plan:posts.publish",
      "decide:posts.publish",
      "run:posts.publish",
    ]);
    expect(world.posts.get("128")?.status).toBe("published");
  });

  it("hands the operation's code the parsed input, the door, the person and the plan it checked", async () => {
    const caller = personCaller(world, ALL_PERMISSIONS);
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128", extra: "dropped" },
        door: "site",
        caller,
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    const [context, input] = spiesOf(fixtures.publish).run.mock.calls[0];
    expect(input).toEqual({ id: "128" });
    expect(context).toMatchObject({
      door: "site",
      access: { kind: "person", person: caller.person },
    });
    expect(context.plan).toBe(outcome.plan);
    expect(outcome.plan?.id).toMatch(UUID_V7);
  });

  it("runs a plain read without a plan, and asks the rules about it all the same", async () => {
    const rules = recordingRules(world);
    const outcome = await list.run(
      {
        operation: "posts.list",
        input: {},
        door: "local",
        caller: personCaller(world, ["read-posts"]),
      },
      { activity: NO_ROWS, approval: rules }
    );
    expect(outcome).toMatchObject({
      status: "done",
      exitCode: 0,
      result: { items: [{ id: "128" }] },
    });
    expect(outcome.plan).toBeUndefined();
    expect(rules.questions).toMatchObject([{ level: "read", planId: null }]);
    expect(spiesOf(fixtures.list).run.mock.calls[0][0].plan).toBeNull();
  });
});

describe("input that does not parse", () => {
  it("is refused with exit 1 before anything else is asked", async () => {
    const caller = personCaller(world, ALL_PERMISSIONS);
    const rules = recordingRules(world);
    const outcome = await list.run(
      { operation: "posts.publish", input: { id: 128 }, door: "local", caller },
      { activity: NO_ROWS, approval: rules }
    );
    expect(outcome).toMatchObject({ status: "invalid", exitCode: 1 });
    expect(wordsOf(outcome)).toContain("id");
    expect(world.log).toEqual([]);
  });

  it("names an operation the list does not have, with exit 1", async () => {
    const outcome = await list.run(
      { operation: "posts.nope", input: {}, door: "local", caller: NO_ONE },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "invalid", exitCode: 1 });
    expect(wordsOf(outcome)).toContain("posts.nope");
  });
});

describe("the door", () => {
  /** A caller each door can bring, holding every permission a fixture needs. */
  function callerFor(door: Door): RunCaller {
    return door === "deploy"
      ? DEPLOYMENT
      : personCaller(world, ALL_PERMISSIONS, { superAdmin: true });
  }

  /** One operation on each set of doors the list allows, with input that parses. */
  function onEachSetOfDoors(): [OperationDefinition, unknown][] {
    return [
      [fixtures.reset, {}], // local
      [fixtures.share, {}], // site
      [fixtures.list, {}], // local, site
      [fixtures.migrate, {}], // local, deploy
      [fixtures.find, {}], // chat
    ];
  }

  const DOORS: readonly Door[] = ["local", "deploy", "site", "chat"];

  it("refuses every door an operation does not declare, with exit 2, before anything is read, naming its doors and the command that reaches one", async () => {
    let refusedCount = 0;
    for (const [op, input] of onEachSetOfDoors()) {
      for (const door of DOORS.filter(d => !op.doors.includes(d))) {
        world.log.length = 0;
        const outcome = await list.run(
          { operation: op.id, input, door, caller: callerFor(door) },
          { activity: NO_ROWS, approval: recordingRules(world) }
        );
        expect(outcome, `${op.id} on ${door}`).toMatchObject({
          status: "refused",
          exitCode: 2,
        });
        expect(codeOf(outcome)).toBe("OPERATION_DOOR_REFUSED");
        expect(world.log, `${op.id} on ${door}`).toEqual([]);
        expect(touched(op)).toBe(false);
        const words = wordsOf(outcome);
        if (op.doors.includes("local")) {
          expect(words).toContain(`\`nextly ${op.command.join(" ")}\``);
          expect(words).toContain("on this machine");
        }
        if (op.doors.includes("site")) expect(words).toContain("saved site");
        if (op.doors.includes("deploy"))
          expect(words).toContain("deploy pipeline");
        if (op.doors.includes("chat")) expect(words).toContain("chat app");
        refusedCount++;
      }
    }
    // 3 + 3 + 2 + 2 + 3 refusals: the loop ran over every pair it should have.
    expect(refusedCount).toBe(13);
  });

  it("lets each operation run on every door it declares (control)", async () => {
    let ran = 0;
    for (const [op, input] of onEachSetOfDoors()) {
      for (const door of op.doors) {
        const outcome = await list.run(
          { operation: op.id, input, door, caller: callerFor(door) },
          { activity: NO_ROWS, approval: recordingRules(world) }
        );
        expect(outcome, `${op.id} on ${door}`).toMatchObject({
          status: "done",
          exitCode: 0,
        });
        ran++;
      }
    }
    expect(ran).toBe(7);
  });

  it("checks the door before the input's permission, so a refused door asks nothing of the person", async () => {
    const caller = personCaller(world, []);
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "chat",
        caller,
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(codeOf(outcome)).toBe("OPERATION_DOOR_REFUSED");
    expect(caller.holds).not.toHaveBeenCalled();
  });
});

describe("the permission", () => {
  it("refuses a person without the operation's permission with exit 2, naming it, before the operation's code is called", async () => {
    const caller = personCaller(world, ["read-posts", "update-posts"]);
    const rules = recordingRules(world);
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller,
      },
      { activity: NO_ROWS, approval: rules }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect(wordsOf(outcome)).toContain("`publish-posts`");
    expect(wordsOf(outcome)).toContain("Ed Editor");
    expect(world.log).toEqual(["holds:publish-posts"]);
    expect(touched(fixtures.publish)).toBe(false);
    expect(world.posts.get("128")?.status).toBe("draft");
  });

  it("refuses a dry run the same way, returning no plan", async () => {
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, []),
        dryRun: true,
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(outcome.plan).toBeUndefined();
    expect(touched(fixtures.publish)).toBe(false);
  });

  it("checks each operation's own permission, on every door it runs on", async () => {
    const checked: string[] = [];
    for (const [op, door] of [
      [fixtures.list, "site"],
      [fixtures.create, "local"],
      [fixtures.purge, "site"],
    ] as const) {
      const caller = personCaller(world, []);
      await list.run(
        { operation: op.id, input: op.examples[0].input, door, caller },
        { activity: NO_ROWS, approval: recordingRules(world) }
      );
      checked.push(
        ...caller.holds.mock.calls.map(([name]) => `${op.id}:${String(name)}`)
      );
    }
    expect(checked).toEqual([
      "posts.list:read-posts",
      "posts.create:create-posts",
      "posts.purge:delete-posts",
    ]);
  });
});

describe("access checks are never off", () => {
  it("refuses an operation on the site's data with no person, on every door it runs on, before anything is read", async () => {
    let refusals = 0;
    for (const op of [
      fixtures.list,
      fixtures.create,
      fixtures.publish,
      fixtures.share,
      fixtures.find,
    ]) {
      for (const door of op.doors) {
        for (const caller of [NO_ONE, DEPLOYMENT]) {
          const outcome = await list.run(
            { operation: op.id, input: op.examples[0].input, door, caller },
            { activity: NO_ROWS, approval: recordingRules(world) }
          );
          expect(outcome, `${op.id} on ${door}`).toMatchObject({
            status: "refused",
            exitCode: 2,
          });
          expect(codeOf(outcome)).toBe("OPERATION_NEEDS_PERSON");
          refusals++;
        }
      }
    }
    expect(refusals).toBe(16);
    expect(world.log).toEqual([]);
  });

  it("runs a plugin's read of its own data only as a person, with no stored permission asked", async () => {
    const refused = await list.run(
      { operation: "seo.report", input: {}, door: "local", caller: NO_ONE },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(codeOf(refused)).toBe("OPERATION_NEEDS_PERSON");
    const caller = personCaller(world, []);
    const ran = await list.run(
      { operation: "seo.report", input: {}, door: "local", caller },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(ran).toMatchObject({ status: "done", exitCode: 0 });
    expect(caller.holds).not.toHaveBeenCalled();
    expect(spiesOf(fixtures.report).run.mock.calls[0][0].access).toEqual({
      kind: "person",
      person: caller.person,
    });
  });

  it("gives an operation on the site's data the person's access, never trust", async () => {
    for (const op of [
      fixtures.list,
      fixtures.create,
      fixtures.publish,
      fixtures.purge,
    ]) {
      const caller = personCaller(world, ALL_PERMISSIONS);
      await list.run(
        {
          operation: op.id,
          input: op.examples[0].input,
          door: "local",
          caller,
        },
        { activity: NO_ROWS, approval: recordingRules(world) }
      );
      expect(spiesOf(op).run.mock.calls[0][0].access, op.id).toEqual({
        kind: "person",
        person: caller.person,
      });
    }
  });

  it("runs maintenance without access checks on this machine, as no one before an administrator exists, and in a deploy as the deployment", async () => {
    await list.run(
      { operation: "migrate", input: {}, door: "local", caller: NO_ONE },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    await list.run(
      { operation: "migrate", input: {}, door: "deploy", caller: DEPLOYMENT },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    const [onThisMachine, inDeploy] = spiesOf(
      fixtures.migrate
    ).run.mock.calls.map(([context]) => context.access);
    expect(onThisMachine).toMatchObject({ kind: "maintenance", by: null });
    expect(inDeploy).toMatchObject({ kind: "maintenance", by: "deployment" });
  });

  it("refuses maintenance that removes data to a person who is not a super-admin, and runs it for one who is", async () => {
    const editor = personCaller(world, ALL_PERMISSIONS);
    const refused = await list.run(
      { operation: "db.reset", input: {}, door: "local", caller: editor },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(refused).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(refused)).toBe("LOCAL_OWNER_NOT_SUPER_ADMIN");
    expect(touched(fixtures.reset)).toBe(false);

    const admin = personCaller(world, [], {
      superAdmin: true,
      name: "Ada Admin",
    });
    const ran = await list.run(
      { operation: "db.reset", input: {}, door: "local", caller: admin },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(ran).toMatchObject({ status: "done", exitCode: 0 });
    expect(spiesOf(fixtures.reset).run.mock.calls[0][0].access).toMatchObject({
      kind: "maintenance",
      by: admin.person,
    });

    // Maintenance that removes nothing asks no role of the person.
    const migrated = await list.run(
      {
        operation: "migrate",
        input: {},
        door: "local",
        caller: personCaller(world, []),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(migrated).toMatchObject({ status: "done", exitCode: 0 });
  });

  it("gives project work no site data and no person, on this machine", async () => {
    const outcome = await list.run(
      { operation: "types.generate", input: {}, door: "local", caller: NO_ONE },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(spiesOf(fixtures.types).run.mock.calls[0][0].access).toEqual({
      kind: "project",
      reason: "Writes the generated types file in the project.",
    });
  });

  /**
   * `op` declared on `doors`, as no assembled list would let it be: the run
   * path must refuse it on its own, not rely on the list's check.
   */
  async function handBuilt(
    op: OperationDefinition,
    doors: Door[]
  ): Promise<RunnableOperation> {
    const shown = list.byId(op.id);
    if (shown === undefined) throw new Error(`no ${op.id}`);
    return { ...shown, doors, plan: op.plan, run: op.run };
  }

  it.each([
    ["maintenance", "site"],
    ["maintenance", "chat"],
    ["project", "site"],
    ["project", "deploy"],
  ] as const)(
    "refuses %s declared on the %s door when it runs, whatever the list let through",
    async (kind, door) => {
      const op = kind === "maintenance" ? fixtures.migrate : fixtures.types;
      const outcome = await runOperation(
        await handBuilt(op, [door]),
        {
          operation: op.id,
          input: {},
          door,
          caller:
            door === "deploy"
              ? DEPLOYMENT
              : personCaller(world, ALL_PERMISSIONS, { superAdmin: true }),
        },
        { activity: NO_ROWS, approval: recordingRules(world) }
      );
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("OPERATION_DOOR_REFUSED");
      expect(touched(op)).toBe(false);
    }
  );
});

describe("the site's data handed to the operation's code", () => {
  /** Handles that record the access each was asked for, and hand back a marker. */
  function recordingSite() {
    const asked: OperationAccess[] = [];
    return {
      asked,
      forAccess: vi.fn((access: OperationAccess) => {
        asked.push(access);
        return {
          nextly: {
            find: () => Promise.resolve(access.kind),
          } as unknown as Nextly,
        };
      }),
    };
  }

  it("is the door's handle for the access the run path decided, given to the plan and the run alike", async () => {
    const site = recordingSite();
    const caller = personCaller(world, ALL_PERMISSIONS);
    // Each phase reads through its own view of the one handle the door made,
    // while that phase lasts.
    const read: unknown[] = [];
    spiesOf(fixtures.publish).plan?.mockImplementationOnce(async context => {
      read.push(await context.site?.nextly.find({} as never));
      return { steps: ["Publish"], triggers: [], target: { id: "128" } };
    });
    spiesOf(fixtures.publish).run.mockImplementationOnce(async context => {
      read.push(await context.site?.nextly.find({} as never));
      return { id: "128" };
    });
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller,
      },
      { activity: NO_ROWS, approval: recordingRules(world), site }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(site.asked).toEqual([{ kind: "person", person: caller.person }]);
    expect(read).toEqual(["person", "person"]);
  });

  it("is asked for maintenance with the maintenance access, and never for project work, which gets none", async () => {
    const site = recordingSite();
    await list.run(
      { operation: "migrate", input: {}, door: "local", caller: NO_ONE },
      { activity: NO_ROWS, approval: recordingRules(world), site }
    );
    await list.run(
      { operation: "types.generate", input: {}, door: "local", caller: NO_ONE },
      { activity: NO_ROWS, approval: recordingRules(world), site }
    );
    expect(site.asked).toMatchObject([{ kind: "maintenance", by: null }]);
    expect(spiesOf(fixtures.types).run.mock.calls[0][0].site).toBeNull();
  });

  it("gives schema upkeep a handle that is not a thenable either", async () => {
    // A handle with a `then` of its own: the view must hide it, or awaiting
    // the handle would give whatever that `then` hands over.
    const nextly = {
      find: () => Promise.resolve([]),
      then: (resolve: (value: unknown) => void) => resolve("not the handle"),
    } as unknown as Nextly;
    let same: boolean | undefined;
    spiesOf(fixtures.migrate).run.mockImplementationOnce(async context => {
      same = (await context.site.nextly) === context.site.nextly;
      return { applied: 0 };
    });
    const outcome = await list.run(
      { operation: "migrate", input: {}, door: "local", caller: NO_ONE },
      {
        activity: NO_ROWS,
        approval: recordingRules(world),
        site: { forAccess: () => ({ nextly }) },
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(same).toBe(true);
  });

  it("is never asked for before the access is decided, nor for a refused run", async () => {
    const site = recordingSite();
    await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, []),
      },
      { activity: NO_ROWS, approval: recordingRules(world), site }
    );
    expect(site.forAccess).not.toHaveBeenCalled();
  });

  it("is null where the door gives none", async () => {
    await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(spiesOf(fixtures.publish).run.mock.calls[0][0].site).toBeNull();
  });
});

describe("the site's data as a boundary, not a default", () => {
  /**
   * A Direct API stand-in recording each call it was handed, answering as
   * `answers` says for a call named there and with an empty result otherwise.
   */
  function fakeNextly(
    answers: Record<
      string,
      (args: Record<string, unknown>) => Promise<unknown>
    > = {}
  ) {
    const calls: { method: string; args: Record<string, unknown> }[] = [];
    const method =
      (name: string) =>
      (args: Record<string, unknown> = {}) => {
        calls.push({ method: name, args });
        return (
          answers[name]?.(args) ?? Promise.resolve({ items: [], item: {} })
        );
      };
    return {
      calls,
      nextly: {
        defaultConfig: { overrideAccess: false },
        find: method("find"),
        findByID: method("findByID"),
        create: method("create"),
        update: method("update"),
        delete: method("delete"),
        bulkDelete: method("bulkDelete"),
        publish: method("publish"),
        unpublish: method("unpublish"),
        duplicate: method("duplicate"),
        updateSingle: method("updateSingle"),
        versions: { restore: method("versions.restore") },
        users: { find: method("users.find"), create: method("users.create") },
        // Built as the Direct API builds its namespaces: an object literal,
        // which inherits Object.prototype's functions.
        media: {
          find: method("media.find"),
          upload: method("media.upload"),
          copyOf: method("media.copyOf"),
          copiesOf: method("media.copiesOf"),
          folders: { create: method("media.folders.create") },
        },
        notices: { find: method("notices.find") },
        translations: {
          acceptSuggestion: method("translations.acceptSuggestion"),
        },
        workflows: {
          takeStep: method("workflows.takeStep"),
          stepMany: method("workflows.stepMany"),
          reviewState: method("workflows.reviewState"),
          settings: { read: method("workflows.settings.read") },
        },
        releases: {
          find: method("releases.find"),
          listMembers: method("releases.listMembers"),
        },
        findSingle: method("findSingle"),
        findSingles: method("findSingles"),
        // Service getters the Direct API keeps for itself, which check no one.
        userService: { update: method("userService.update") },
        rbacRoleService: { assign: method("rbacRoleService.assign") },
      } as unknown as Nextly,
    };
  }

  /** Runs `posts.publish` with its plan and run replaced by `plan` and `run`. */
  async function runWith(
    nextly: Nextly,
    plan: (site: Nextly) => Promise<unknown>,
    run: (site: Nextly) => Promise<unknown> = () =>
      Promise.resolve({ id: "128" }),
    version?: Record<string, string>
  ) {
    spiesOf(fixtures.publish).plan?.mockImplementationOnce(async context => {
      await plan(context.site.nextly);
      return {
        steps: ["Publish"],
        triggers: [],
        target: { id: "128" },
        ...(version ? { version } : {}),
      };
    });
    spiesOf(fixtures.publish).run.mockImplementationOnce(context =>
      run(context.site.nextly)
    );
    const caller = personCaller(world, ALL_PERMISSIONS);
    return list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller,
      },
      {
        activity: NO_ROWS,
        approval: recordingRules(world),
        site: { forAccess: () => ({ nextly }) },
      }
    );
  }

  it.each([
    ["a create", (n: Nextly) => n.create({ collection: "posts", data: {} })],
    [
      "an update",
      (n: Nextly) => n.update({ collection: "posts", id: "1", data: {} }),
    ],
    [
      "a namespace's write",
      (n: Nextly) =>
        (n.media as unknown as { upload(a: unknown): Promise<unknown> }).upload(
          { data: {} }
        ),
    ],
  ])(
    "refuses %s while planning: the plan's handle only reads",
    async (_case, write) => {
      const fake = fakeNextly();
      const outcome = await runWith(fake.nextly, write);
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
      expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "every Single, which creates a missing one",
      (n: Nextly) => n.findSingles({}),
    ],
    [
      "a Single, which creates it when missing",
      (n: Nextly) => n.findSingle({ slug: "site-settings" }),
    ],
  ])("refuses a read of %s while planning", async (_case, read) => {
    const fake = fakeNextly();
    const outcome = await runWith(fake.nextly, read);
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
  });

  it("lets the plan read a Single that it asks not to create (control)", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(fake.nextly, n =>
      n.findSingle({ slug: "site-settings", createIfMissing: false })
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual(["findSingle"]);
  });

  it("lets the plan read (control)", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(fake.nextly, n =>
      n.findByID({ collection: "posts", id: "128" })
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual(["findByID"]);
  });

  it.each([
    ["trust", { overrideAccess: true }],
    ["another person", { user: { id: "someone-else" } }],
    ["a plugin's person", { principal: { kind: "member", id: "m-1" } }],
  ])(
    "refuses a call asking for %s, ending the run failed",
    async (_case, extra) => {
      const fake = fakeNextly();
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n =>
          n.update({
            collection: "posts",
            id: "128",
            data: {},
            ...(extra as Record<string, unknown>),
          })
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect((outcome.error as NextlyError).code).toBe("FORBIDDEN");
      expect(fake.calls).toEqual([]);
    }
  );

  it("refuses a call naming the person it acts as too, with claims of its own: the handle names the caller itself", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        n.update({
          collection: "posts",
          id: "128",
          data: {},
          user: { id: "user-1", role: "super-admin" },
        })
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
  });

  it.each([
    [
      "a service the Direct API keeps for itself",
      (n: Nextly) =>
        (
          n as unknown as {
            userService: { update(a: unknown): Promise<unknown> };
          }
        ).userService.update({ id: "user-1", role: "super-admin" }),
    ],
    [
      "another such service, merely reached",
      (n: Nextly) => {
        void (n as unknown as { rbacRoleService: unknown }).rbacRoleService;
        return Promise.resolve();
      },
    ],
    [
      "another account's notices",
      (n: Nextly) =>
        (
          n as unknown as { notices: { find(a: unknown): Promise<unknown> } }
        ).notices.find({ userId: "someone-else" }),
    ],
    [
      "a call naming an account by id",
      (n: Nextly) =>
        (n.releases as unknown as { find(a: unknown): Promise<unknown> }).find({
          userId: "someone-else",
        }),
    ],
    [
      "a namespace not on the list",
      (n: Nextly) =>
        (n.users as unknown as { find(a: unknown): Promise<unknown> }).find({}),
    ],
  ])("refuses %s during a person's run", async (_case, reach) => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => reach(n)
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect((outcome.error as NextlyError).code).toBe("FORBIDDEN");
    expect(fake.calls).toEqual([]);
  });

  it.each([
    "actor",
    "apiKeyId",
    "fieldAccessUser",
    "trusted",
    "authenticatedScope",
    "request",
  ])("refuses a call carrying `%s` during a person's run", async key => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        n.update({
          collection: "posts",
          id: "128",
          data: {},
          ...({ [key]: { id: "someone" } } as Record<string, unknown>),
        })
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
  });

  it.each([
    "valueOf",
    "toString",
    "constructor",
    "__proto__",
    "hasOwnProperty",
  ])(
    "refuses a namespace's inherited `%s`, which would hand back the raw namespace",
    async key => {
      const fake = fakeNextly();
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n => {
          const reached = (n.media as unknown as Record<string, unknown>)[key];
          return Promise.resolve(
            reached === undefined ? { id: "128" } : { reached: true }
          );
        }
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect((outcome.error as NextlyError).code).toBe("FORBIDDEN");
    }
  );

  it("holds a namespace's own nested namespace to the same rules", async () => {
    const fake = fakeNextly();
    const folders = (n: Nextly) =>
      (
        n.media as unknown as {
          folders: { create(a: unknown): Promise<unknown> };
        }
      ).folders;
    const ran = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await folders(n).create({ name: "Spring" });
        return { id: "128" };
      }
    );
    expect(ran).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual(["media.folders.create"]);
    const refused = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => folders(n).create({ name: "Spring", overrideAccess: true })
    );
    expect(refused).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toHaveLength(1);
  });

  it("is not a thenable: awaiting the handle gives the handle itself, while planning and running", async () => {
    const fake = fakeNextly();
    const seen: boolean[] = [];
    const outcome = await runWith(
      fake.nextly,
      async n => {
        seen.push((await n) === n);
      },
      async n => {
        seen.push((await n) === n);
        return { id: "128" };
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(seen).toEqual([true, true]);
  });

  it("refuses roles a call names for its caller, which a namespace would hand to code rules", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        (
          n.releases as unknown as { listMembers(a: unknown): Promise<unknown> }
        ).listMembers({
          releaseId: "r1",
          userRoles: ["super-admin"],
        })
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
  });

  it("hands the service only an argument's own keys: a caller hidden on a prototype never reaches it", async () => {
    const fake = fakeNextly();
    const hidden = Object.assign(
      Object.create({
        userId: "ada",
        overrideAccess: true,
        user: { id: "ada" },
      }) as object,
      {
        releaseId: "r1",
        filter: Object.assign(Object.create({ userId: "ada" }) as object, {
          status: "draft",
        }),
      }
    );
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        (
          n.releases as unknown as { listMembers(a: unknown): Promise<unknown> }
        ).listMembers(hidden)
    );
    expect(outcome).toMatchObject({ status: "done" });
    const handed = fake.calls[0]?.args as Record<string, unknown>;
    expect(handed).toEqual({ releaseId: "r1", filter: { status: "draft" } });
    for (const key of ["userId", "overrideAccess", "user"]) {
      expect(key in handed, key).toBe(false);
    }
    // Nested options too: `toEqual` reads own keys alone, so this is asked
    // of the object itself.
    expect("userId" in (handed.filter as object)).toBe(false);
    expect(Object.getPrototypeOf(handed)).toBe(Object.prototype);
  });

  it("lets a person's own releases call through (control)", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await (
          n.releases as unknown as { listMembers(a: unknown): Promise<unknown> }
        ).listMembers({
          releaseId: "r1",
        });
        return { id: "128" };
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls).toEqual([
      { method: "releases.listMembers", args: { releaseId: "r1" } },
    ]);
  });

  it("lets a person's run use what the list names, at the top and in a namespace (control)", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.find({ collection: "posts" });
        await (
          n.media as unknown as { upload(a: unknown): Promise<unknown> }
        ).upload({});
        return { id: "128" };
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual(["find", "media.upload"]);
  });

  it("refuses the handle's own defaults, read or changed", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => {
        (n.defaultConfig as { overrideAccess?: boolean }).overrideAccess = true;
        return Promise.resolve({ id: "128" });
      }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.nextly.defaultConfig.overrideAccess).toBe(false);
  });

  it("refuses a write of the plan's own entry that asks to overwrite whatever is stored", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        n.update({
          collection: "posts",
          id: "128",
          data: { title: "A", _overwrite: true },
        }),
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
  });

  it("hands a Single's version the plan read to its update", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.updateSingle({ slug: "site-settings", data: { title: "A" } });
        await n.updateSingle({ slug: "footer", data: { title: "B" } });
        return { id: "128" };
      },
      { single: "site-settings", rev: "4" }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(
      fake.calls.map(c => (c.args.data as { _rev?: string })._rev)
    ).toEqual(["4", undefined]);
  });

  it("judges a Single's write by the option its call selects the Single with: `slug` for an update, `single` for a restore", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        // Each writes the footer, whatever its other option says.
        await n.updateSingle({
          single: "site-settings",
          slug: "footer",
          data: { title: "B", _rev: "9" },
        } as never);
        await (
          n.versions as unknown as { restore(a: unknown): Promise<unknown> }
        ).restore({
          single: "footer",
          slug: "site-settings",
          versionNo: 1,
          _rev: "9",
        });
        return { id: "128" };
      },
      { single: "site-settings", rev: "4" }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual([
      "updateSingle",
      "versions.restore",
    ]);
    expect((fake.calls[0]?.args.data as { _rev?: string })._rev).toBe("9");
    expect(fake.calls[1]?.args._rev).toBe("9");
  });

  it("hands the version the plan read to the write of the plan's own entry, and to no other, and the one its save confirmed after", async () => {
    const fake = revisingNextly("7");
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "A" },
        });
        await n.update({
          collection: "pages",
          id: "128",
          data: { title: "B" },
        });
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "C", _rev: "8" },
        });
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(
      fake.calls.map(c => (c.args.data as { _rev?: string })._rev)
    ).toEqual(["7", undefined, "8"]);
  });

  it("refuses a write of the plan's own entry that names another version than the plan read", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        n.update({
          collection: "posts",
          id: "128",
          data: { title: "C", _rev: "8" },
        }),
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
  });

  it("keeps an overwrite hidden on a prototype of the data from the service, and still hands it the planned version", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        n.update({
          collection: "posts",
          id: "128",
          data: Object.assign(Object.create({ _overwrite: true }) as object, {
            title: "C",
          }),
        }),
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "done" });
    const data = fake.calls[0]?.args.data as Record<string, unknown>;
    expect("_overwrite" in data).toBe(false);
    expect(data._rev).toBe("7");
  });

  it.each([
    [
      "an update",
      (n: Nextly) =>
        n.update({
          collection: "posts",
          where: { id: { equals: "128" } },
          data: { title: "C" },
        } as never),
    ],
    [
      "a delete",
      (n: Nextly) =>
        n.delete({ collection: "posts", where: { id: { equals: "128" } } }),
    ],
    [
      "a bulk delete",
      (n: Nextly) =>
        (
          n as unknown as { bulkDelete(a: unknown): Promise<unknown> }
        ).bulkDelete({
          collection: "posts",
          ids: ["128"],
        }),
    ],
    [
      "an update whose own id is undefined beside a where",
      (n: Nextly) =>
        n.update({
          collection: "posts",
          id: undefined,
          where: { id: { equals: "128" } },
          data: { title: "C" },
        } as never),
    ],
    [
      "an update whose own id is empty beside a where",
      (n: Nextly) =>
        n.update({
          collection: "posts",
          id: "",
          where: { id: { equals: "128" } },
          data: { title: "C" },
        } as never),
    ],
    [
      "an update naming the entry and a where too",
      (n: Nextly) =>
        n.update({
          collection: "posts",
          id: "128",
          where: { id: { equals: "129" } },
          data: { title: "C" },
        } as never),
    ],
    [
      "a bulk delete naming an unrelated id beside its list",
      (n: Nextly) =>
        (
          n as unknown as { bulkDelete(a: unknown): Promise<unknown> }
        ).bulkDelete({
          collection: "posts",
          id: "128",
          ids: ["128", "129"],
        }),
    ],
    [
      "an update of another entry of the plan's collection",
      (n: Nextly) =>
        n.update({ collection: "posts", id: "129", data: { title: "C" } }),
    ],
  ])(
    "refuses %s of the plan's collection that picks its entries some way other than by id",
    async (_case, write) => {
      const fake = fakeNextly();
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        write,
        { collection: "posts", id: "128", rev: "7" }
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
    }
  );

  it("holds a restore of the plan's own Single to the planned version, and refuses its overwrite or another version", async () => {
    const fake = fakeNextly();
    const single = { single: "site-settings", rev: "4" };
    const restore = (n: Nextly, extra: Record<string, unknown>) =>
      (
        n.versions as unknown as { restore(a: unknown): Promise<unknown> }
      ).restore({
        single: "site-settings",
        versionNo: 1,
        ...extra,
      });
    const stamped = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await restore(n, {});
        return { id: "128" };
      },
      single
    );
    expect(stamped).toMatchObject({ status: "done" });
    expect(fake.calls[0]?.args._rev).toBe("4");
    for (const extra of [{ _overwrite: true }, { _rev: "5" }]) {
      const refused = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n => restore(n, extra),
        single
      );
      expect(refused, JSON.stringify(extra)).toMatchObject({
        status: "failed",
        exitCode: 1,
      });
    }
    expect(fake.calls).toHaveLength(1);
  });

  it("holds a restore of the plan's own entry to the planned version, and refuses its overwrite", async () => {
    const fake = fakeNextly();
    const restore = (n: Nextly, extra: Record<string, unknown>) =>
      (
        n.versions as unknown as { restore(a: unknown): Promise<unknown> }
      ).restore({
        collection: "posts",
        id: "128",
        versionNo: 1,
        ...extra,
      });
    const stamped = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await restore(n, {});
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(stamped).toMatchObject({ status: "done" });
    expect(fake.calls[0]?.args._rev).toBe("7");
    const overwrite = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => restore(n, { _overwrite: true }),
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(overwrite).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toHaveLength(1);
  });

  it("refuses a write of the plan's own entry it can't hold to the planned version: a translation accepted into it", async () => {
    const fake = fakeNextly();
    const accept = (n: Nextly, id: string) =>
      (
        n.translations as unknown as {
          acceptSuggestion(a: unknown): Promise<unknown>;
        }
      ).acceptSuggestion({
        collection: "posts",
        id,
        locale: "fr",
        suggestionId: "s1",
      });
    const target = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => accept(n, "128"),
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(target).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
    // The control: the same acceptance into another entry goes through.
    const other = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => accept(n, "129"),
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(other).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual([
      "translations.acceptSuggestion",
    ]);
  });

  it.each([
    [
      "one step",
      (n: Nextly, single: string) =>
        (
          n.workflows as unknown as { takeStep(a: unknown): Promise<unknown> }
        ).takeStep({
          document: { single },
          step: "approve",
          parts: "all",
          seen: [],
        }),
    ],
    [
      "a step over several documents",
      (n: Nextly, single: string) =>
        (
          n.workflows as unknown as { stepMany(a: unknown): Promise<unknown> }
        ).stepMany({
          step: "approve",
          documents: [{ document: { single }, parts: "all", seen: [] }],
        }),
    ],
  ])(
    "refuses a write of the plan's own Single it can't hold to the planned version: a workflow's %s",
    async (_, step) => {
      const fake = fakeNextly();
      const target = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n => step(n, "settings"),
        { single: "settings", rev: "3" }
      );
      expect(target).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
      const other = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n => step(n, "footer"),
        { single: "settings", rev: "3" }
      );
      expect(other).toMatchObject({ status: "done" });
      expect(fake.calls).toHaveLength(1);
    }
  );

  it("stops a run whose code catches its target's stale write and goes on, and writes nothing more through the handle", async () => {
    const fake = fakeNextly({ update: () => Promise.reject(staleVersion()) });
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n
          .update({ collection: "posts", id: "128", data: { title: "C" } })
          .catch(() => undefined);
        await n
          .create({ collection: "pages", data: { title: "P" } })
          .catch(() => undefined);
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(fake.calls.map(c => c.method)).toEqual(["update"]);
  });

  it("goes on after a caught failure that is not its target's stale write (control)", async () => {
    const fake = fakeNextly({
      update: () => Promise.reject(NextlyError.conflict({ message: "No." })),
    });
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n
          .update({ collection: "posts", id: "128", data: { title: "C" } })
          .catch(() => undefined);
        await n.create({ collection: "pages", data: { title: "P" } });
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(fake.calls.map(c => c.method)).toEqual(["update", "create"]);
  });

  it.each([
    [
      "its target's stale write",
      () => Promise.reject(staleVersion()),
      "OPERATION_STOPPED_AT_CHANGED_TARGET",
    ],
    [
      "any other failure",
      () => Promise.reject(NextlyError.conflict({ message: "No." })),
      undefined,
    ],
  ])(
    "answers no outcome after %s while another write it started is still in flight",
    async (_, failure, code) => {
      let settled = false;
      const fake = fakeNextly({
        update: failure,
        create: () =>
          new Promise(resolve =>
            setTimeout(() => {
              settled = true;
              resolve({ item: {} });
            }, 30)
          ),
      });
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n =>
          Promise.all([
            n.create({ collection: "pages", data: { title: "P" } }),
            n.update({ collection: "posts", id: "128", data: { title: "C" } }),
          ]),
        { collection: "posts", id: "128", rev: "7" }
      );
      expect(outcome.exitCode).not.toBe(0);
      expect(codeOf(outcome)).toBe(code);
      expect(settled).toBe(true);
    }
  );

  it("ends the plan's handle before the run: a read kept from planning is refused, the run's own read is answered", async () => {
    const fake = fakeNextly();
    let planned: Nextly | undefined;
    let kept: unknown;
    let own: unknown;
    const outcome = await runWith(
      fake.nextly,
      n => {
        planned = n;
        return Promise.resolve();
      },
      async n => {
        if (planned === undefined) throw new Error("no plan handle");
        kept = await planned.find({ collection: "posts" }).catch(e => e);
        own = await n.find({ collection: "posts" });
        return { id: "128" };
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(kept).toMatchObject({ code: "FORBIDDEN" });
    expect(own).toEqual({ items: [], item: {} });
    expect(fake.calls.map(c => c.method)).toEqual(["find"]);
  });

  it("refuses a call through an ended handle before reading its options", async () => {
    const fake = fakeNextly();
    let kept: Nextly | undefined;
    await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => {
        kept = n;
        return Promise.resolve({ id: "128" });
      }
    );
    if (kept === undefined) throw new Error("no handle");
    let read = false;
    const options = {
      get collection() {
        read = true;
        throw new Error("an option that throws when read");
      },
    };
    const call = (kept as unknown as { find(a: unknown): Promise<unknown> })
      .find;
    let answer: Promise<unknown> | undefined;
    expect(() => {
      answer = call(options);
    }).not.toThrow();
    await expect(answer).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(read).toBe(false);
  });

  it("ends a call whose option throws when read as that rejection, never a throw, on an open handle", async () => {
    const fake = fakeNextly();
    let threw = false;
    let answer: Promise<unknown> | undefined;
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        const options = {
          get collection(): string {
            throw new Error("an option that throws when read");
          },
        };
        try {
          answer = (
            n as unknown as { find(a: unknown): Promise<unknown> }
          ).find(options);
        } catch {
          threw = true;
        }
        await answer?.catch(() => undefined);
        return { id: "128" };
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(threw).toBe(false);
    await expect(answer).rejects.toThrow("an option that throws when read");
    expect(fake.calls).toEqual([]);
  });

  it("refuses, after its target's stale write, a read of a Single that would create it, and still answers one that won't", async () => {
    const fake = fakeNextly({ update: () => Promise.reject(staleVersion()) });
    const answers: unknown[] = [];
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n
          .update({ collection: "posts", id: "128", data: { title: "C" } })
          .catch(() => undefined);
        answers.push(
          await n.findSingle({ slug: "footer" } as never).catch(e => e)
        );
        answers.push(
          await n
            .findSingle({ slug: "footer", createIfMissing: false } as never)
            .catch(e => e)
        );
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(answers[0]).toMatchObject({ code: "FORBIDDEN" });
    expect(fake.calls.map(c => c.method)).toEqual(["update", "findSingle"]);
    expect(fake.calls[1]?.args.createIfMissing).toBe(false);
  });

  it("leaves no rejection unhandled when the code starts its target's write and never awaits it", async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listen);
    try {
      const fake = fakeNextly({
        update: () => Promise.reject(staleVersion()),
      });
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n => {
          void n.update({
            collection: "posts",
            id: "128",
            data: { title: "C" },
          });
          return Promise.resolve({ id: "128" });
        },
        { collection: "posts", id: "128", rev: "7" }
      );
      expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
      // Unhandled rejections are reported after the microtasks settle.
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listen);
    }
  });

  it.each([
    ["the plan's", 1],
    ["the run's", 2],
  ])(
    "ends as a failure, never a throw, when the door's handle can't be read for %s phase",
    async (_, failingRead) => {
      let reads = 0;
      const site = {
        get nextly(): Nextly {
          reads += 1;
          if (reads === failingRead) throw new Error("the handle is gone");
          return fakeNextly().nextly;
        },
      };
      spiesOf(fixtures.publish).plan?.mockImplementationOnce(() =>
        Promise.resolve({
          steps: ["Publish"],
          triggers: [],
          target: { id: "128" },
        })
      );
      spiesOf(fixtures.publish).run.mockImplementationOnce(() =>
        Promise.resolve({ id: "128" })
      );
      const outcome = await list.run(
        {
          operation: "posts.publish",
          input: { id: "128" },
          door: "local",
          caller: personCaller(world, ALL_PERMISSIONS),
        },
        {
          activity: NO_ROWS,
          approval: recordingRules(world),
          site: { forAccess: () => site },
        }
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    }
  );

  it.each([
    [
      "a count",
      (n: Nextly) =>
        n.count({
          collection: "posts",
          where: { secret: { equals: "guess" } },
          frameworkFilter: true,
        } as never),
    ],
    [
      "a find",
      (n: Nextly) =>
        n.find({
          collection: "posts",
          where: { secret: { equals: "guess" } },
          frameworkFilter: true,
        } as never),
    ],
    [
      "a find asking it false",
      (n: Nextly) =>
        n.find({
          collection: "posts",
          where: { secret: { equals: "guess" } },
          frameworkFilter: false,
        } as never),
    ],
  ])(
    "refuses %s of a person's run that exempts its where from the filterable-field check",
    async (_, call) => {
      const fake = fakeNextly();
      Object.assign(fake.nextly, {
        count: (a: Record<string, unknown>) => {
          fake.calls.push({ method: "count", args: a });
          return Promise.resolve(0);
        },
      });
      const outcome = await runWith(fake.nextly, () => Promise.resolve(), call);
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
    }
  );

  it.each([
    // Each inherits the exemption, so no own key of it shows it.
    [
      "an array",
      () =>
        Object.assign(
          Object.setPrototypeOf(
            [],
            Object.create(Array.prototype, {
              frameworkFilter: { value: true },
            })
          ) as object,
          { collection: "posts", where: { secret: { equals: "guess" } } }
        ),
    ],
    [
      "a date",
      () =>
        Object.assign(
          Object.setPrototypeOf(
            new Date(0),
            Object.create(Date.prototype, { frameworkFilter: { value: true } })
          ) as object,
          { collection: "posts", where: { secret: { equals: "guess" } } }
        ),
    ],
    [
      "bytes",
      () =>
        Object.assign(
          Object.setPrototypeOf(
            new Uint8Array(1),
            Object.create(Uint8Array.prototype, {
              frameworkFilter: { value: true },
            })
          ) as object,
          { collection: "posts", where: { secret: { equals: "guess" } } }
        ),
    ],
  ])(
    "refuses %s as a call's options, whatever it carries",
    async (_, options) => {
      const fake = fakeNextly();
      Object.assign(fake.nextly, {
        count: (a: unknown) => {
          fake.calls.push({
            method: "count",
            args: a as Record<string, unknown>,
          });
          return Promise.resolve(0);
        },
      });
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        n => n.count(options() as never)
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
    }
  );

  /** Data that is a list, with its own `_rev` and an inherited `_overwrite`. */
  function listData(rev: string): object {
    return Object.assign(
      Object.setPrototypeOf(
        [],
        Object.create(Array.prototype, { _overwrite: { value: true } })
      ) as object,
      { _rev: rev, title: "C" }
    );
  }

  it.each([
    [
      "a Single's update",
      (n: Nextly) =>
        n.updateSingle({ slug: "site-settings", data: listData("4") } as never),
      { single: "site-settings", rev: "4" },
    ],
    [
      "an entry's update",
      (n: Nextly) =>
        n.update({
          collection: "posts",
          id: "128",
          data: listData("4"),
        } as never),
      { collection: "posts", id: "128", rev: "4" },
    ],
  ])(
    "refuses %s of the plan's own target whose data is not one object, whatever it inherits",
    async (_, call, version) => {
      const fake = fakeNextly();
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        call,
        version
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
    }
  );

  it("keeps a list among a target write's field values as given (control)", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        n.update({
          collection: "posts",
          id: "128",
          data: { tags: ["a", "b"] },
        }),
      { collection: "posts", id: "128", rev: "4" }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls[0]?.args.data).toEqual({ tags: ["a", "b"], _rev: "4" });
  });

  it("lets a person's run filter by its own where, checked like any caller's (control)", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n =>
        n.find({ collection: "posts", where: { title: { equals: "Spring" } } })
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual(["find"]);
  });

  /**
   * A service that checks a save's version, entry by entry, and moves the
   * entry's version on, as the collection service does; its answer names the
   * new version (`item._rev`), or, with `"none"`, names none.
   */
  function revisingNextly(start: string, answer: "rev" | "none" = "rev") {
    const stored = new Map<string, string>();
    return fakeNextly({
      update: args => {
        const key = `${String(args.collection)}/${String(args.id)}`;
        const now = stored.get(key) ?? start;
        const given = (args.data as { _rev?: string } | undefined)?._rev;
        if (given !== undefined && given !== now) {
          return Promise.reject(staleVersion());
        }
        const next = String(Number(now) + 1);
        stored.set(key, next);
        return Promise.resolve({
          item:
            answer === "rev" ? { id: args.id, _rev: next } : { id: args.id },
        });
      },
    });
  }

  it("hands a second save of the plan's target the version its own first save confirmed, never a stop", async () => {
    const fake = revisingNextly("7");
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "A" },
        });
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "B" },
        });
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(
      fake.calls.map(c => (c.args.data as { _rev?: string })._rev)
    ).toEqual(["7", "8"]);
  });

  it("still stops a second save where someone else saved the target in between (control)", async () => {
    const fake = revisingNextly("7");
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "A" },
        });
        // Someone else's save, between the two: the stored version moves on.
        await fake.nextly.update({
          collection: "posts",
          id: "128",
          data: { title: "Theirs" },
        });
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "B" },
        });
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
  });

  it("refuses a second save of the plan's target where the first reported no version to hold it to", async () => {
    const fake = revisingNextly("7", "none");
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "A" },
        });
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "B" },
        });
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toHaveLength(1);
  });

  it("lets a run duplicate the plan's own entry, which it only reads as the copy's source", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => n.duplicate({ collection: "posts", id: "128" }),
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual(["duplicate"]);
  });

  it("ends a stopped run with its own refusal, asking the rules nothing more, where planning again fails", async () => {
    const fake = fakeNextly({ update: () => Promise.reject(staleVersion()) });
    const plan = spiesOf(fixtures.publish).plan;
    plan?.mockImplementationOnce(() =>
      Promise.resolve({
        steps: ["Publish"],
        triggers: [],
        target: { id: "128" },
        version: { collection: "posts", id: "128", rev: "7" },
      })
    );
    plan?.mockImplementationOnce(() =>
      Promise.reject(new Error("planning again failed"))
    );
    spiesOf(fixtures.publish).run.mockImplementationOnce(context =>
      context.site === null
        ? Promise.resolve(null)
        : context.site.nextly.update({
            collection: "posts",
            id: "128",
            data: { title: "C" },
          })
    );
    const rules = recordingRules(world);
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      {
        activity: NO_ROWS,
        approval: rules,
        site: { forAccess: () => ({ nextly: fake.nextly }) },
      }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(outcome.plan).toBeUndefined();
    // Asked once, about the run; never about a plan that could not be made.
    expect(rules.questions).toHaveLength(1);
  });

  it("ends a call whose nested option throws when read as that rejection, never a throw", async () => {
    const fake = fakeNextly();
    let threw = false;
    let answer: Promise<unknown> | undefined;
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        const documents = [
          {
            get document(): unknown {
              throw new Error("a document that throws when read");
            },
          },
        ];
        try {
          answer = (
            n.workflows as unknown as { stepMany(a: unknown): Promise<unknown> }
          ).stepMany({ step: "approve", documents });
        } catch {
          threw = true;
        }
        await answer?.catch(() => undefined);
        return { id: "128" };
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(threw).toBe(false);
    await expect(answer).rejects.toThrow("a document that throws when read");
    expect(fake.calls).toEqual([]);
  });

  it("refuses a call through the handle once the run has ended", async () => {
    const fake = fakeNextly();
    let kept: Nextly | undefined;
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => {
        kept = n;
        return Promise.resolve({ id: "128" });
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    if (kept === undefined) throw new Error("no handle");
    await expect(
      kept.create({ collection: "pages", data: {} })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fake.calls).toEqual([]);
  });

  it("hands a hook's context through as given, a circular one too, and copies a circular option without looping", async () => {
    const fake = fakeNextly();
    const context: Record<string, unknown> = {
      note: "from the operation",
      // A hook's context may hold a function: it is passed on, never judged.
      log: () => undefined,
    };
    context.self = context;
    const filter: Record<string, unknown> = { status: "draft" };
    filter.self = filter;
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.create({ collection: "pages", data: {}, context });
        await (
          n.releases as unknown as {
            listMembers(a: unknown): Promise<unknown>;
          }
        ).listMembers({ releaseId: "r1", filter });
      }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls[0]?.args.context).toBe(context);
    const handed = fake.calls[1]?.args.filter as Record<string, unknown>;
    expect(handed).not.toBe(filter);
    expect(handed.status).toBe("draft");
    expect(handed.self).toBe(handed);
  });

  it.each([
    [
      "a function as the options, an own caller option on it",
      (n: Nextly) =>
        n.find(
          Object.assign(() => undefined, {
            collection: "secrets",
            overrideAccess: true,
          }) as never
        ),
      undefined,
    ],
    [
      "a function as the data of the plan's own entry, asking to overwrite",
      (n: Nextly) =>
        n.update({
          collection: "posts",
          id: "128",
          data: Object.assign(() => undefined, { _overwrite: true }) as never,
        }),
      { collection: "posts", id: "128", rev: "7" },
    ],
  ])(
    "refuses %s: a call's options are data, never a function",
    async (_, call, version) => {
      const fake = fakeNextly();
      const outcome = await runWith(
        fake.nextly,
        () => Promise.resolve(),
        call,
        version
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
    }
  );

  it("lets a plan read a workflow's review state and settings, and a namespace's other reads by their own names", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(fake.nextly, async n => {
      const workflows = n.workflows as unknown as {
        reviewState(a: unknown): Promise<unknown>;
        settings: { read(a: unknown): Promise<unknown> };
      };
      await workflows.reviewState({
        document: { collection: "posts", id: "128" },
      });
      await workflows.settings.read({ slug: "editorial" });
      // An image's copies, by address: nothing is resized or stored.
      const media = n.media as unknown as {
        copyOf(a: unknown): Promise<unknown>;
        copiesOf(a: unknown): Promise<unknown>;
      };
      await media.copyOf({ id: "m1", width: 640 });
      await media.copiesOf({ id: "m1", upTo: 1280 });
    });
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual([
      "workflows.reviewState",
      "workflows.settings.read",
      "media.copyOf",
      "media.copiesOf",
    ]);
  });

  it("lets a plan ask what a publish or an unpublish would do, which changes nothing", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(fake.nextly, async n => {
      await n.publish({
        collection: "posts",
        id: "128",
        locales: "all",
        describe: true,
      } as never);
      await n.unpublish({
        collection: "posts",
        id: "128",
        locales: "all",
        describe: true,
      } as never);
    });
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls.map(c => c.method)).toEqual(["publish", "unpublish"]);
    // Handed on as asked: no version stamped on a description.
    expect(fake.calls[0]?.args.data).toBeUndefined();
  });

  it.each([
    ["without describe", {}],
    ["with describe false", { describe: false }],
    ["with describe as text", { describe: "yes" }],
  ])(
    "still refuses a plan's publish %s, which changes the entry (control)",
    async (_, extra) => {
      const fake = fakeNextly();
      const outcome = await runWith(fake.nextly, n =>
        n.publish({
          collection: "posts",
          id: "128",
          locales: "all",
          ...extra,
        } as never)
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(fake.calls).toEqual([]);
    }
  );

  it("lets a run describe a publish of its target without taking the description for a save of it", async () => {
    const fake = revisingNextly("7");
    const outcome = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      async n => {
        await n.publish({
          collection: "posts",
          id: "128",
          locales: "all",
          describe: true,
        } as never);
        await n.update({
          collection: "posts",
          id: "128",
          data: { title: "A" },
        });
        // A description of another entry of the plan's collection writes it
        // no more than this one does.
        await n.publish({
          collection: "posts",
          id: "129",
          locales: "all",
          describe: true,
        } as never);
        return { id: "128" };
      },
      { collection: "posts", id: "128", rev: "7" }
    );
    expect(outcome).toMatchObject({ status: "done" });
    expect(fake.calls[0]?.args.data).toBeUndefined();
    expect((fake.calls[1]?.args.data as { _rev?: string })._rev).toBe("7");
    expect(fake.calls.map(c => c.method)).toEqual([
      "publish",
      "update",
      "publish",
    ]);
  });

  it("still refuses a plan's workflow step, a write by its name (control)", async () => {
    const fake = fakeNextly();
    const outcome = await runWith(fake.nextly, n =>
      (
        n.workflows as unknown as { takeStep(a: unknown): Promise<unknown> }
      ).takeStep({
        document: { collection: "posts", id: "128" },
        step: "approve",
        parts: "all",
        seen: [],
      })
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(fake.calls).toEqual([]);
  });

  it("never reads a property off the list, so its getter does no work, and still reads one on it (control)", async () => {
    const fake = fakeNextly();
    const reached: string[] = [];
    Object.defineProperty(fake.nextly, "secretService", {
      get() {
        reached.push("secretService");
        return { run: () => Promise.resolve() };
      },
    });
    Object.defineProperty(fake.nextly, "count", {
      get() {
        reached.push("count");
        return () => Promise.resolve(3);
      },
    });
    const off = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => {
        void (n as unknown as Record<string, unknown>).secretService;
        return Promise.resolve();
      }
    );
    expect(off).toMatchObject({ status: "failed", exitCode: 1 });
    const on = await runWith(
      fake.nextly,
      () => Promise.resolve(),
      n => n.count({ collection: "pages" })
    );
    expect(on).toMatchObject({ status: "done", result: 3 });
    expect(reached).toEqual(["count"]);
  });
});

describe("who may ask through which door", () => {
  /** `op` as the run path reads it, declared on `doors`. */
  function onDoors(op: OperationDefinition, doors: Door[]): RunnableOperation {
    const shown = list.byId(op.id);
    if (shown === undefined) throw new Error(`no ${op.id}`);
    return { ...shown, doors, plan: op.plan, run: op.run };
  }

  it("refuses no one off this machine and the deployment off a deploy, before anything is read", async () => {
    let refusals = 0;
    for (const op of [
      onDoors(fixtures.reset, ["local", "deploy"]), // maintenance that removes data
      onDoors(fixtures.migrate, ["local", "deploy"]),
      onDoors(fixtures.retitle, ["local", "deploy", "site", "chat"]),
    ]) {
      for (const door of op.doors) {
        for (const caller of [NO_ONE, DEPLOYMENT]) {
          const paired =
            (caller.kind === "none" && door === "local") ||
            (caller.kind === "deployment" && door === "deploy");
          if (paired) continue;
          world.log.length = 0;
          const outcome = await runOperation(
            op,
            { operation: op.id, input: op.examples[0].input, door, caller },
            { activity: NO_ROWS, approval: recordingRules(world) }
          );
          expect(outcome, `${op.id}: ${caller.kind} on ${door}`).toMatchObject({
            status: "refused",
            exitCode: 2,
          });
          expect(codeOf(outcome)).toBe("OPERATION_NEEDS_PERSON");
          expect(world.log, `${op.id}: ${caller.kind} on ${door}`).toEqual([]);
          refusals++;
        }
      }
    }
    expect(refusals).toBe(10);
    expect(touched(fixtures.reset) || touched(fixtures.migrate)).toBe(false);
  });

  it("lets a person ask through every door the operation declares (control)", async () => {
    const op = onDoors(fixtures.migrate, ["local", "deploy"]);
    for (const door of op.doors) {
      const outcome = await runOperation(
        op,
        { operation: op.id, input: {}, door, caller: personCaller(world, []) },
        { activity: NO_ROWS, approval: recordingRules(world) }
      );
      expect(outcome, door).toMatchObject({ status: "done", exitCode: 0 });
    }
  });

  it("refuses the chat door to an operation chat apps may not see, naming only the doors it runs on", async () => {
    const op = {
      ...onDoors(fixtures.retitle, ["local", "chat"]),
      chatExposed: false,
    };
    const outcome = await runOperation(
      op,
      {
        operation: op.id,
        input: { id: "128", title: "Summer" },
        door: "chat",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(codeOf(outcome)).toBe("OPERATION_DOOR_REFUSED");
    expect(wordsOf(outcome)).not.toContain("It runs only on this machine, or");
    expect(wordsOf(outcome)).toContain("It runs only on this machine.");
    expect(touched(fixtures.retitle)).toBe(false);
  });

  it("refuses a request naming another operation than the one it reached, with exit 1", async () => {
    const outcome = await runOperation(
      onDoors(fixtures.publish, ["local"]),
      {
        operation: "posts.purge",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "invalid", exitCode: 1 });
    expect(world.log).toEqual([]);
  });
});

describe("trust outside the fixed sets", () => {
  it.each([
    [
      "a plugin's maintenance operation",
      "seo.rebuild",
      { kind: "plugin", name: "@nextlyhq/plugin-seo" },
    ],
    [
      "core's maintenance operation outside the set",
      "content.purge",
      { kind: "core" },
    ],
  ] as const)(
    "refuses %s when it runs, whatever the list let through",
    async (_case, id, source) => {
      const shown = list.byId("migrate");
      if (shown === undefined) throw new Error("no migrate");
      const op: RunnableOperation = {
        ...shown,
        id,
        command: id.split("."),
        source,
        plan: fixtures.migrate.plan,
        run: fixtures.migrate.run,
      };
      const outcome = await runOperation(
        op,
        {
          operation: id,
          input: {},
          door: "local",
          caller: personCaller(world, []),
        },
        { activity: NO_ROWS, approval: recordingRules(world) }
      );
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("OPERATION_NOT_TRUSTED");
      expect(touched(fixtures.migrate)).toBe(false);
    }
  );
});

describe("a dry run", () => {
  it("returns the plan, with its level, what it sets off, an ID and a fingerprint, and changes nothing", async () => {
    const rules = recordingRules(world);
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
        dryRun: true,
      },
      { activity: NO_ROWS, approval: rules }
    );
    expect(outcome).toMatchObject({
      status: "planned",
      exitCode: 0,
      result: null,
    });
    expect(outcome.plan).toMatchObject({
      level: "change",
      steps: ['Publish "Spring menu"'],
      triggers: [
        { kind: "webhook", count: 1, detail: "https://hooks.example/publish" },
      ],
      target: { id: "128", status: "draft", title: "Spring menu" },
    });
    expect(outcome.plan?.id).toMatch(UUID_V7);
    expect(outcome.plan?.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
    // The rules are asked the question a real run would ask them, marked as
    // a dry run so they start no approval request for it.
    expect(rules.questions).toMatchObject([
      { operation: { id: "posts.publish" }, level: "change", dryRun: true },
    ]);
    expect(world.posts.get("128")?.status).toBe("draft");
  });

  it("returns no plan when the rules refuse the run, and the plan when they would hold it for approval", async () => {
    const error = new CliError("APPROVALS_NOT_AVAILABLE", {
      what: "No.",
      why: "Rules.",
      next: "Wait.",
    });
    const dryRun = (answer: ApprovalAnswer) =>
      list.run(
        {
          operation: "posts.publish",
          input: { id: "128" },
          door: "site",
          caller: personCaller(world, ALL_PERMISSIONS),
          dryRun: true,
        },
        { activity: NO_ROWS, approval: recordingRules(world, answer) }
      );
    const refused = await dryRun({ kind: "refuse", error });
    expect(refused).toMatchObject({ status: "refused", exitCode: 2, error });
    expect(refused.plan).toBeUndefined();
    const held = await dryRun({ kind: "hold", approval: APPROVAL });
    expect(held).toMatchObject({ status: "planned", exitCode: 0 });
    expect(held.plan?.target).toMatchObject({ title: "Spring menu" });
    expect(held.approval).toBeUndefined();
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
  });

  it("is refused with exit 1 for an operation that offers none, before anything is read", async () => {
    const outcome = await list.run(
      {
        operation: "types.generate",
        input: {},
        door: "local",
        caller: NO_ONE,
        dryRun: true,
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "invalid", exitCode: 1 });
    expect(wordsOf(outcome)).toContain("dry run");
    expect(touched(fixtures.types)).toBe(false);
  });
});

describe("the approval rules", () => {
  it("are given each run's level, raised by its input, with its effects and what it sets off", async () => {
    const rules = recordingRules(world);
    const caller = personCaller(world, ALL_PERMISSIONS);
    const ids = (count: number) =>
      Array.from({ length: count }, (_, i) => String(i + 1));
    for (const [operation, input] of [
      ["posts.list", {}],
      ["posts.create", { title: "Spring" }],
      ["posts.publish", { id: "128" }],
      ["posts.purge", { id: "128" }],
      ["posts.update", { ids: ids(25) }],
      ["posts.update", { ids: ids(26) }],
    ] as const) {
      await list.run(
        { operation, input, door: "local", caller },
        { activity: NO_ROWS, approval: rules }
      );
    }
    expect(
      rules.questions.map(q => [
        q.operation.id,
        q.level,
        q.effects.destroys,
        q.triggers.length,
      ])
    ).toEqual([
      ["posts.list", "read", false, 0],
      ["posts.create", "draft", false, 0],
      ["posts.publish", "change", false, 1],
      ["posts.purge", "critical", true, 0],
      ["posts.update", "draft", false, 0],
      ["posts.update", "change", false, 0],
    ]);
    expect(
      rules.questions.every(
        q => q.door === "local" && q.caller === "person" && !q.dryRun
      )
    ).toBe(true);
    expect(rules.questions[2].planId).toMatch(UUID_V7);
  });

  it("hold a run for approval with exit 5, returning the plan and the request, and nothing runs", async () => {
    const approval = APPROVAL;
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "site",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      {
        activity: NO_ROWS,
        approval: recordingRules(world, { kind: "hold", approval }),
      }
    );
    expect(outcome).toMatchObject({
      status: "held",
      exitCode: 5,
      approval,
      result: null,
    });
    expect(outcome.plan?.level).toBe("change");
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
    expect(world.posts.get("128")?.status).toBe("draft");
  });

  it("refuse a run with exit 2 and their own error, and nothing runs", async () => {
    const error = new CliError("APPROVALS_NOT_AVAILABLE", {
      what: "No.",
      why: "Rules.",
      next: "Wait.",
    });
    const answer: ApprovalAnswer = { kind: "refuse", error };
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "site",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world, answer) }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2, error });
    expect(outcome.plan).toBeUndefined();
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
  });

  it.each([
    ["an answer spelled another way", { kind: "Refuse" }],
    ["an empty answer", {}],
    ["no answer at all", null],
    ["a hold with no request", { kind: "hold" }],
    ["a refusal with no error", { kind: "refuse" }],
  ])("refuse the run on %s, and nothing runs", async (_case, answer) => {
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      {
        activity: NO_ROWS,
        approval: recordingRules(world, answer as unknown as ApprovalAnswer),
      }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("APPROVALS_NOT_AVAILABLE");
    expect(outcome.plan).toBeUndefined();
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
  });
});

describe("a refusal through the site and chat doors", () => {
  /** Whether anything the plan read from the post is anywhere in `outcome`. */
  function carriesTarget(outcome: OperationRunOutcome): boolean {
    const error = outcome.error instanceof CliError ? outcome.error : undefined;
    const text = JSON.stringify({
      ...outcome,
      error: error && [error.what, error.why, error.next, error.logContext],
    });
    return text.includes("Spring menu");
  }

  it.each(["site", "chat"] as const)(
    "gives away nothing the plan read on the %s door, for a dry run or a real one, under the shipped rules",
    async door => {
      for (const dryRun of [true, false]) {
        const outcome = await list.run(
          {
            operation: "posts.retitle",
            input: { id: "128", title: "Summer" },
            door,
            caller: personCaller(world, ALL_PERMISSIONS),
            dryRun,
          },
          { activity: NO_ROWS, approval: LOCAL_AND_DEPLOY_APPROVALS }
        );
        expect(outcome, `dry run: ${dryRun}`).toMatchObject({
          status: "refused",
          exitCode: 2,
        });
        expect(codeOf(outcome)).toBe("APPROVALS_NOT_AVAILABLE");
        expect(outcome.plan).toBeUndefined();
        expect(carriesTarget(outcome), `dry run: ${dryRun}`).toBe(false);
      }
      // The plan did read the post: the refusal is what held it back.
      expect(spiesOf(fixtures.retitle).plan).toHaveBeenCalledTimes(2);
      expect(spiesOf(fixtures.retitle).run).not.toHaveBeenCalled();
    }
  );

  it("gives the plan on this machine, where the shipped rules let it run (control)", async () => {
    const outcome = await list.run(
      {
        operation: "posts.retitle",
        input: { id: "128", title: "Summer" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
        dryRun: true,
      },
      { activity: NO_ROWS, approval: LOCAL_AND_DEPLOY_APPROVALS }
    );
    expect(outcome).toMatchObject({ status: "planned", exitCode: 0 });
    expect(carriesTarget(outcome)).toBe(true);
  });
});

/** What the collection service answers a save handed an old version. */
function staleVersion(): NextlyError {
  return new NextlyError({
    code: "STALE_VERSION",
    publicMessage: "This entry changed since it was read.",
  });
}

/** The version the stand-in service holds of each entry, by `collection/id`: "1" until saved. */
let storedRevs = new Map<string, string>();

beforeEach(() => {
  storedRevs = new Map();
});

/**
 * A door's handle whose save of an entry the service checks as the
 * collection service does: one handed a version other than the one stored is
 * refused as stale; one handed the stored version, or none, is saved, and the
 * entry's version moves on.
 */
const VERSIONED_SITE = {
  forAccess: () => ({
    nextly: {
      update: (args: { collection: string; id: string; data?: object }) => {
        const key = `${args.collection}/${args.id}`;
        const stored = storedRevs.get(key) ?? "1";
        const given = (args.data as { _rev?: unknown } | undefined)?._rev;
        if (given !== undefined && given !== stored) {
          return Promise.reject(staleVersion());
        }
        storedRevs.set(key, String(Number(stored) + 1));
        return Promise.resolve({ item: { id: args.id } });
      },
    } as unknown as Nextly,
  }),
};

/** The publish's own code saving the plan's entry through the handle. */
function targetSave() {
  return async (context: OperationRunContext) => {
    if (context.site === null) throw new Error("no site handle");
    return context.site.nextly.update({
      collection: "posts",
      id: "128",
      data: { status: "published" },
    });
  };
}

/**
 * That save, after the entry was saved by someone else in between (its
 * version moved past the one the plan read) and after `meanwhile`: the
 * service refuses it as stale.
 */
function staleWrite(meanwhile: () => void = () => {}) {
  return async (context: OperationRunContext) => {
    storedRevs.set("posts/128", "2");
    meanwhile();
    return targetSave()(context);
  };
}

describe("a run bound to a plan", () => {
  async function planOf(input: unknown = { id: "128" }) {
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input,
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
        dryRun: true,
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    if (!outcome.plan) throw new Error("no plan");
    return outcome.plan;
  }

  function boundRun(
    planned: { id: string; fingerprint: string },
    input: unknown = { id: "128" }
  ) {
    const rules = recordingRules(world);
    return {
      rules,
      outcome: list.run(
        {
          operation: "posts.publish",
          input,
          door: "local",
          caller: personCaller(world, ALL_PERMISSIONS),
          boundTo: { planId: planned.id, fingerprint: planned.fingerprint },
        },
        { activity: NO_ROWS, approval: rules, site: VERSIONED_SITE }
      ),
    };
  }

  it("runs when its target is as the plan found it (control)", async () => {
    const planned = await planOf();
    const { outcome } = boundRun(planned);
    expect(await outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(
      spiesOf(fixtures.publish).run.mock.calls[0][0].plan.fingerprint
    ).toBe(planned.fingerprint);
    expect(world.posts.get("128")?.status).toBe("published");
  });

  it("saves through the service when its target is as the plan read it, the service handed the planned version (control)", async () => {
    const planned = await planOf();
    spiesOf(fixtures.publish).run.mockImplementationOnce(targetSave());
    const outcome = await boundRun(planned).outcome;
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(storedRevs.get("posts/128")).toBe("2");
  });

  it("changes nothing when its target was edited since, returning the fresh plan with exit 2 where a dry run would be allowed", async () => {
    const planned = await planOf();
    const post = world.posts.get("128");
    if (post) post.title = "Spring menu (edited)";
    const { outcome: pending, rules } = boundRun(planned);
    const outcome = await pending;
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_PLAN_CHANGED");
    expect(outcome.plan?.fingerprint).not.toBe(planned.fingerprint);
    expect(outcome.plan?.id).not.toBe(planned.id);
    expect(outcome.plan?.target).toMatchObject({
      title: "Spring menu (edited)",
    });
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
    // Asked once, as a dry run of the same request would ask, and never
    // allowed to go on to the run.
    expect(rules.questions).toMatchObject([{ dryRun: true }]);
    expect(world.posts.get("128")?.status).toBe("draft");
  });

  it("returns no fresh plan, and the rules' own refusal, where a dry run of the same request would be refused", async () => {
    const outcome = await list.run(
      {
        operation: "posts.retitle",
        input: { id: "128", title: "Summer" },
        door: "site",
        caller: personCaller(world, ALL_PERMISSIONS),
        boundTo: { planId: "p", fingerprint: "sha256:00" },
      },
      { activity: NO_ROWS, approval: LOCAL_AND_DEPLOY_APPROVALS }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("APPROVALS_NOT_AVAILABLE");
    expect(outcome.plan).toBeUndefined();
    expect(JSON.stringify(outcome)).not.toContain("Spring menu");
    expect(spiesOf(fixtures.retitle).run).not.toHaveBeenCalled();
  });

  it("changes nothing when what it would set off changed since, its target the same", async () => {
    const planned = await planOf();
    world.webhooks = 5000;
    const outcome = await boundRun(planned).outcome;
    expect(codeOf(outcome)).toBe("OPERATION_PLAN_CHANGED");
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
    expect(world.posts.get("128")?.status).toBe("draft");
  });

  it("changes nothing when asked with other input than the plan's", async () => {
    world.posts.set("129", { status: "draft", title: "Spring menu" });
    const planned = await planOf({ id: "128" });
    const outcome = await boundRun(planned, { id: "129" }).outcome;
    expect(codeOf(outcome)).toBe("OPERATION_PLAN_CHANGED");
    expect(world.posts.get("129")?.status).toBe("draft");
  });

  it("stops where the owning service finds the target changed inside its own transaction, saying so, with the fresh plan", async () => {
    const planned = await planOf();
    // The service's own check, as a save handed an old version answers it,
    // after the run path's comparison passed: an edit in between.
    spiesOf(fixtures.publish).run.mockImplementationOnce(
      staleWrite(() => {
        const post = world.posts.get("128");
        if (post) post.title = "Edited meanwhile";
      })
    );
    const outcome = await boundRun(planned).outcome;
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(wordsOf(outcome)).not.toContain("Nothing was changed");
    expect(outcome.plan?.target).toMatchObject({ title: "Edited meanwhile" });
    expect(outcome.plan?.fingerprint).not.toBe(planned.fingerprint);
  });

  it("returns no fresh plan after the service's refusal where the rules refuse the fresh plan's level", async () => {
    // The plan's level rises to critical once the entry's title changes; the
    // rules let a change run and refuse anything critical.
    const raised: OperationDefinition = {
      ...fixtures.publish,
      raise: [
        {
          when: "the title was edited",
          level: "critical",
          applies: ({ target }) => String(target?.title).includes("Edited"),
        },
      ],
    };
    const shown = list.byId("posts.publish");
    if (shown === undefined) throw new Error("no publish");
    const op: RunnableOperation = {
      ...shown,
      raise: raised.raise,
      plan: raised.plan,
      run: raised.run,
    };
    spiesOf(fixtures.publish).run.mockImplementationOnce(
      staleWrite(() => {
        const post = world.posts.get("128");
        if (post) post.title = "Edited meanwhile";
      })
    );
    const refusal = new CliError("APPROVALS_NOT_AVAILABLE", {
      what: "No.",
      why: "Critical.",
      next: "Ask.",
    });
    const questions: ApprovalQuestion[] = [];
    const outcome = await runOperation(
      op,
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      {
        site: VERSIONED_SITE,
        activity: NO_ROWS,
        approval: {
          decide: question => {
            questions.push(question);
            return Promise.resolve(
              question.level === "critical"
                ? { kind: "refuse", error: refusal }
                : { kind: "run" }
            );
          },
        },
      }
    );
    // Still the stopped run's own refusal, which says earlier writes were
    // kept; only the plan is withheld.
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(wordsOf(outcome)).toContain("were kept");
    expect(outcome.plan).toBeUndefined();
    expect(JSON.stringify(outcome)).not.toContain("Edited meanwhile");
    // Asked once for the run, then about the fresh plan as a dry run.
    expect(questions.map(q => [q.level, q.dryRun])).toEqual([
      ["change", false],
      ["critical", true],
    ]);
  });

  it("keeps the stopped run's refusal, which says what it kept, where the rules fail on the fresh plan", async () => {
    const planned = await planOf();
    spiesOf(fixtures.publish).run.mockImplementationOnce(staleWrite());
    let calls = 0;
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
        boundTo: { planId: planned.id, fingerprint: planned.fingerprint },
      },
      {
        site: VERSIONED_SITE,
        activity: NO_ROWS,
        approval: {
          decide: () =>
            ++calls === 1
              ? Promise.resolve({ kind: "run" })
              : Promise.reject(new Error("rules unreachable")),
        },
      }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(outcome.plan).toBeUndefined();
  });

  it("keeps the stopped run's refusal where the rules' answer about the fresh plan can't even be read", async () => {
    const planned = await planOf();
    spiesOf(fixtures.publish).run.mockImplementationOnce(staleWrite());
    let calls = 0;
    const unreadable = {
      get kind(): string {
        throw new Error("an answer that can't be read");
      },
    };
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
        boundTo: { planId: planned.id, fingerprint: planned.fingerprint },
      },
      {
        site: VERSIONED_SITE,
        activity: NO_ROWS,
        approval: {
          decide: () =>
            Promise.resolve(
              ++calls === 1 ? { kind: "run" } : unreadable
            ) as never,
        },
      }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(outcome.plan).toBeUndefined();
  });

  it("withholds the fresh plan where the person lost the operation's permission before the run stopped", async () => {
    const planned = await planOf();
    const caller = personCaller(world, ALL_PERMISSIONS);
    let allowed = true;
    caller.holds.mockImplementation((permission: string) =>
      Promise.resolve(allowed && ALL_PERMISSIONS.includes(permission))
    );
    spiesOf(fixtures.publish).run.mockImplementationOnce(
      staleWrite(() => {
        allowed = false;
      })
    );
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller,
        boundTo: { planId: planned.id, fingerprint: planned.fingerprint },
      },
      {
        activity: NO_ROWS,
        approval: recordingRules(world),
        site: VERSIONED_SITE,
      }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(outcome.plan).toBeUndefined();
  });

  it("ends a stale write of some other entry as that failure, with its own error, never as the plan's target changing", async () => {
    const planned = await planOf();
    spiesOf(fixtures.publish).run.mockImplementationOnce(async context => {
      if (context.site === null) throw new Error("no site handle");
      return context.site.nextly.update({
        collection: "pages",
        id: "9",
        data: { title: "Other", _rev: "3" },
      });
    });
    const outcome = await boundRun(planned).outcome;
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect((outcome.error as NextlyError).code).toBe("STALE_VERSION");
  });

  it("ends any other failure of the owning service as a failure, with exit 1 (control)", async () => {
    spiesOf(fixtures.publish).run.mockImplementationOnce(() =>
      Promise.reject(NextlyError.conflict({ message: "Another conflict." }))
    );
    const outcome = await boundRun(await planOf()).outcome;
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
  });

  it("is refused with exit 1 for a read, which has no plan to bind to", async () => {
    const outcome = await list.run(
      {
        operation: "posts.list",
        input: {},
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
        boundTo: { planId: "p", fingerprint: "sha256:00" },
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "invalid", exitCode: 1 });
    expect(touched(fixtures.list)).toBe(false);
  });
});

describe("an operation's own code going wrong", () => {
  it("ends a plan that throws with exit 1, and runs nothing", async () => {
    const plan = spiesOf(fixtures.publish).plan;
    plan?.mockImplementationOnce(() =>
      Promise.reject(new Error("lost the connection"))
    );
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(wordsOf(outcome)).toContain("lost the connection");
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
  });

  it("ends a plan that answers something that is not a plan with exit 1, and runs nothing", async () => {
    spiesOf(fixtures.publish).plan?.mockImplementationOnce(() =>
      Promise.resolve({ steps: "publish", triggers: [], target: {} })
    );
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
  });

  it.each([
    ["triggers", { steps: [], triggers: new Array(1), target: {} }],
    ["steps", { steps: new Array(1), triggers: [], target: {} }],
  ])(
    "ends a plan whose %s have a hole with exit 1, and runs nothing",
    async (_what, draft) => {
      spiesOf(fixtures.publish).plan?.mockImplementationOnce(() =>
        Promise.resolve(draft)
      );
      const outcome = await list.run(
        {
          operation: "posts.publish",
          input: { id: "128" },
          door: "local",
          caller: personCaller(world, ALL_PERMISSIONS),
        },
        { activity: NO_ROWS, approval: recordingRules(world) }
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
    }
  );

  it("runs what asks a person something only once they said yes to its plan", async () => {
    const run = async (confirm?: () => Promise<boolean>) => {
      const { plan, run: ran } = spiesOf(fixtures.publish);
      ran.mockClear();
      plan?.mockImplementationOnce(() =>
        Promise.resolve({
          steps: ["Publish it."],
          triggers: [],
          target: {},
          asks: "Publish it?",
        })
      );
      const outcome = await list.run(
        {
          operation: "posts.publish",
          input: { id: "128" },
          door: "local",
          caller: personCaller(world, ALL_PERMISSIONS),
        },
        {
          activity: NO_ROWS,
          approval: recordingRules(world),
          ...(confirm === undefined ? {} : { confirm }),
        }
      );
      return [
        outcome.status,
        outcome.exitCode,
        codeOf(outcome),
        ran.mock.calls.length,
      ];
    };
    const no = ["refused", 2, "OPERATION_NOT_CONFIRMED", 0];
    // Nobody to ask, a no, and asking that failed.
    expect(await run()).toEqual(no);
    expect(await run(() => Promise.resolve(false))).toEqual(no);
    expect(
      (await run(() => Promise.reject(new Error("closed")))).slice(0, 2)
    ).toEqual(["failed", 1]);
    expect((await run(() => Promise.resolve(true)))[3]).toBe(1);
  });

  it.each([
    [
      "says whether it removes data for good with something not true or false",
      { removesForGood: "no" },
    ],
    ["asks a person something not text", { asks: true }],
    [
      "counts a summary in part of an item",
      {
        summary: {
          action: "Publish",
          count: 1.5,
          unit: { one: "post", other: "posts" },
        },
      },
    ],
    [
      "counts a summary below zero",
      {
        summary: {
          action: "Publish",
          count: -1,
          unit: { one: "post", other: "posts" },
        },
      },
    ],
    ["gives a summary no unit", { summary: { action: "Publish", count: 1 } }],
    // One form alone can't read right for one and for several.
    [
      "gives a summary's unit as one word",
      { summary: { action: "Publish", count: 1, unit: "posts" } },
    ],
    [
      "gives a summary's unit without its form for one",
      { summary: { action: "Publish", count: 1, unit: { other: "posts" } } },
    ],
    // Publishing destroys nothing, so its plan can't remove anything for good.
    [
      "says it removes data for good, of an operation that destroys nothing",
      { removesForGood: true },
    ],
  ])(
    "ends a plan that %s with exit 1, and runs nothing",
    async (_what, extra) => {
      spiesOf(fixtures.publish).plan?.mockImplementationOnce(() =>
        Promise.resolve({ steps: [], triggers: [], target: {}, ...extra })
      );
      const outcome = await list.run(
        {
          operation: "posts.publish",
          input: { id: "128" },
          door: "local",
          caller: personCaller(world, ALL_PERMISSIONS),
        },
        { activity: NO_ROWS, approval: recordingRules(world) }
      );
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
    }
  );

  it("asks the approval rules with the plan's count and whether it removes data for good, as the plan says them", async () => {
    const ask = async (
      extra: Record<string, unknown>,
      op: "publish" | "purge" = "publish"
    ) => {
      spiesOf(fixtures[op]).plan?.mockImplementationOnce(() =>
        Promise.resolve({
          steps: ["Publish"],
          triggers: [],
          target: {},
          ...extra,
        })
      );
      const rules = recordingRules(world);
      await list.run(
        {
          operation: `posts.${op}`,
          input: { id: "128" },
          door: "local",
          caller: personCaller(world, ALL_PERMISSIONS),
        },
        { activity: NO_ROWS, approval: rules }
      );
      return rules.questions.map(question => question.plan);
    };
    expect(
      await ask({
        summary: {
          action: "Publish",
          count: 40,
          unit: { one: "post", other: "posts" },
        },
        removesForGood: false,
      })
    ).toEqual([{ items: 40, removesForGood: false }]);
    // Only an operation that destroys may say it removes data for good.
    expect(await ask({ removesForGood: true }, "purge")).toEqual([
      { items: null, removesForGood: true },
    ]);
    // Neither said: no count, and whether it removes data for good is unknown.
    expect(await ask({})).toEqual([{ items: null }]);
  });

  it("keeps the plan as it was read, though the operation's code changes the object the plan handed back", async () => {
    const post = world.posts.get("128");
    if (post === undefined) throw new Error("no post");
    const trigger = { kind: "webhook" as const, count: 1 };
    // A plan that hands back the stored row itself, which the run then
    // publishes.
    spiesOf(fixtures.publish).plan?.mockImplementationOnce(() =>
      Promise.resolve({ steps: ["Publish"], triggers: [trigger], target: post })
    );
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    trigger.count = 5000;
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(post.status).toBe("published");
    expect(outcome.plan?.target).toMatchObject({ status: "draft" });
    expect(outcome.plan?.triggers).toEqual([{ kind: "webhook", count: 1 }]);
  });

  it("ends a run whose approval rules throw with exit 1, running nothing and returning no plan", async () => {
    const error = new Error("rules unreachable");
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      {
        activity: NO_ROWS,
        approval: {
          decide: () => Promise.reject(error),
        },
      }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1, error });
    expect(outcome.plan).toBeUndefined();
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
  });

  it("ends a run whose asker turns out unresolved by the time the rules are asked as a failure, never a throw", async () => {
    // A door's caller written in plain JavaScript, whose kind changes once it
    // has been asked about a permission.
    let asked = false;
    const inner = personCaller(world, ALL_PERMISSIONS);
    const flipping = {
      get kind() {
        return asked ? "unresolved" : "person";
      },
      person: inner.person,
      holds: (permission: string) => {
        asked = true;
        return inner.holds(permission);
      },
      isSuperAdmin: inner.isSuperAdmin,
    } as unknown as RunCaller;
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: flipping,
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(spiesOf(fixtures.publish).run).not.toHaveBeenCalled();
  });

  it("keeps bytes the plan read as read, though the operation's code changes them afterwards", async () => {
    const hash = Uint8Array.from([1, 2, 3]);
    spiesOf(fixtures.publish).plan?.mockImplementationOnce(() =>
      Promise.resolve({ steps: ["Publish"], triggers: [], target: { hash } })
    );
    spiesOf(fixtures.publish).run.mockImplementationOnce(() => {
      hash[0] = 9;
      return Promise.resolve({ id: "128" });
    });
    const outcome = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(Array.from(outcome.plan?.target.hash as Uint8Array)).toEqual([
      1, 2, 3,
    ]);
  });

  it("ends a run that throws with exit 1 and its error", async () => {
    const error = new Error("disk full");
    spiesOf(fixtures.create).run.mockImplementationOnce(() =>
      Promise.reject(error)
    );
    const outcome = await list.run(
      {
        operation: "posts.create",
        input: { title: "Spring" },
        door: "local",
        caller: personCaller(world, ALL_PERMISSIONS),
      },
      { activity: NO_ROWS, approval: recordingRules(world) }
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1, error });
  });
});

describe("what the list shows a door", () => {
  it("holds no operation's own code: a door can run one only through the list's run", () => {
    expect(list.operations.length).toBe(12);
    for (const op of list.operations) {
      expect(Object.keys(op), op.id).not.toContain("plan");
      expect(Object.keys(op), op.id).not.toContain("run");
      expect("run" in op, op.id).toBe(false);
    }
  });
});
