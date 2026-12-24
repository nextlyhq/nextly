/**
 * A clean-up (`cleanup`): one of core's fixed set of retention passes, which may run wherever the
 * database settings reach. A person is held to the stored permission it names; on a database the
 * command line holds no one to, it runs as no one. Its door hands it the database it opened, and
 * a plan a view of it that only reads.
 *
 * What separates a correct rule from a plausible broken one:
 * - a check that reads the declared kind alone, so any core or plugin operation could declare
 *   itself a clean-up and run as no one: refusals are shown on an unlisted core operation and a
 *   plugin's, beside the listed one, which starts (the control);
 * - a clean-up that skips the person's permission because it may run as no one elsewhere: shown
 *   refused for a person without it, and run for one with it (the control);
 * - a plan handed the writable database: a plan that deletes is refused, a plan that selects reads
 *   (the control);
 * - a clean-up handed the site, or recorded as an operation run besides its own system run.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CliError } from "../../cli/errors/cli-error";
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationCleanupContext,
  OperationContext,
  OperationDefinition,
} from "../definition";
import { assembleOperationList, type OperationListSources } from "../list";
import { accessFor } from "../run/access";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../run/approval";
import type { OperationRunDependencies } from "../run/request";
import { CLEANUP_OPERATIONS } from "../start-up-checks";

import { writeOperation } from "./fixtures";
import { CLEANUP_ROWS } from "./levels-table";
import {
  DEPLOYMENT,
  NO_ONE,
  newWorld,
  personCaller,
  recordingRules,
  rowsKept,
} from "./run-fixtures";

const SEO_PLUGIN = "@nextlyhq/plugin-seo";

/** A database stand-in: what each call asked, by method. */
function database() {
  const calls: string[] = [];
  const handle = {
    select: vi.fn(() => {
      calls.push("select");
      return Promise.resolve([]);
    }),
    delete: vi.fn(() => {
      calls.push("delete");
      return Promise.resolve(0);
    }),
    getCapabilities: () => ({ dialect: "sqlite" }),
  };
  return {
    calls,
    cleanup: {
      database: handle,
      config: { webhookRetention: null },
    } as unknown as OperationCleanupContext,
  };
}

/** The listed clean-up, its plan and run each reading or writing the handle as told. */
function cleanupOperation(
  overrides: Partial<OperationDefinition> = {},
  seen: { plan?: OperationContext; run?: OperationContext } = {}
): OperationDefinition {
  return writeOperation({
    id: "webhooks.prune",
    command: ["webhooks", "prune"],
    summary: "Run a retention pass",
    description: "Removes queue rows past their retention windows.",
    input: z.object({}).strict(),
    output: z.object({ removed: z.number() }),
    examples: [{ summary: "One pass", input: {} }],
    level: "change",
    effects: {
      destroys: true,
      idempotent: true,
      outside: false,
      spendsAi: false,
    },
    doors: ["local"],
    permission: {
      kind: "cleanup",
      name: "update-webhooks",
      reason: "A retention pass, guarded by its own consent.",
    },
    dryRun: true,
    plan: async context => {
      seen.plan = context;
      await context.cleanup?.database.select("nextly_events", {});
      return { steps: ["Would remove 0 rows."], triggers: [], target: {} };
    },
    run: async context => {
      seen.run = context;
      await context.cleanup?.database.delete("nextly_events", { and: [] });
      return { removed: 0 };
    },
    ...overrides,
  });
}

/** The problems assembling `sources` is refused with, or none. */
async function problemsOf(sources: OperationListSources): Promise<string[]> {
  try {
    await assembleOperationList(sources);
    return [];
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    const problems = error.logContext?.problems;
    return Array.isArray(problems) ? problems.map(String) : [];
  }
}

function codeOf(error: unknown): string | undefined {
  return error instanceof CliError ? error.code : undefined;
}

/** The run path's dependencies, with the database handed for a clean-up. */
function deps(
  cleanup: OperationCleanupContext | undefined,
  activity = rowsKept()
): OperationRunDependencies & { activity: ReturnType<typeof rowsKept> } {
  return {
    approval: LOCAL_AND_DEPLOY_APPROVALS,
    activity,
    ...(cleanup === undefined ? {} : { cleanup }),
  };
}

describe("the clean-ups core may declare", () => {
  it("are exactly the set stated in the levels table", () => {
    expect([...CLEANUP_OPERATIONS].sort()).toEqual([...CLEANUP_ROWS].sort());
  });

  it("start for the listed clean-up (control)", async () => {
    expect(await problemsOf({ core: [cleanupOperation()] })).toEqual([]);
  });

  it("refuse an unlisted core operation and a plugin's that declare one", async () => {
    const problems = await problemsOf({
      core: [
        cleanupOperation({
          id: "content.purge",
          command: ["content", "purge"],
        }),
      ],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: { collections: [], permissions: [] },
          operations: [
            cleanupOperation({
              id: "seo.prune",
              command: ["seo", "prune"],
              source: { kind: "plugin", name: SEO_PLUGIN },
            }),
          ],
        },
      ],
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'Operation "content.purge" from core: it is a clean-up (cleanup), which only core\'s fixed set of clean-ups (webhooks.prune) may be',
        `Operation "seo.prune" from plugin "${SEO_PLUGIN}": it is a clean-up (cleanup), which only core's fixed set of clean-ups (webhooks.prune) may be`,
      ])
    );
  });

  it("refuse one on the site's door, without a reason, or naming a permission not spelled as stored", async () => {
    const problems = await problemsOf({
      core: [
        cleanupOperation({
          doors: ["local", "site"],
          permission: {
            kind: "cleanup",
            name: "webhooks:update",
            reason: "",
          },
        }),
      ],
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'Operation "webhooks.prune" from core: its permission "webhooks:update" is not spelled as permissions are stored (<action>-<slug>, as read-posts)',
        'Operation "webhooks.prune" from core: it is a clean-up (cleanup) but gives no reason',
        'Operation "webhooks.prune" from core: a clean-up runs only on local and deploy, not site',
      ])
    );
  });

  it("refuse an answer for a switched-off configuration from anything but a clean-up", async () => {
    const problems = await problemsOf({
      core: [writeOperation({ switchedOff: () => ({ id: "x" }) })],
    });
    expect(problems).toContainEqual(
      'Operation "posts.publish" from core: it says when its configuration switches it off (switchedOff), which only a clean-up (cleanup) may'
    );
  });
});

describe("a clean-up's run", () => {
  it("holds a person to the permission it names: without it, refused before anything is read", async () => {
    const world = newWorld();
    const { calls, cleanup } = database();
    const list = await assembleOperationList({ core: [cleanupOperation()] });
    const outcome = await list.run(
      {
        operation: "webhooks.prune",
        input: {},
        door: "local",
        caller: personCaller(world, ["delete-webhooks"]),
      },
      deps(cleanup)
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome.error)).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect(world.log).toEqual(["holds:update-webhooks"]);
    expect(calls).toEqual([]);
  });

  it("runs for a person who holds it, as that person, handed the database and no site (control)", async () => {
    const world = newWorld();
    const seen: { plan?: OperationContext; run?: OperationContext } = {};
    const { calls, cleanup } = database();
    const list = await assembleOperationList({
      core: [cleanupOperation({}, seen)],
    });
    const outcome = await list.run(
      {
        operation: "webhooks.prune",
        input: {},
        door: "local",
        caller: personCaller(world, ["update-webhooks"]),
      },
      deps(cleanup)
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(seen.run?.access).toEqual({
      kind: "cleanup",
      reason: "A retention pass, guarded by its own consent.",
      by: { id: "user-1", name: "Ed Editor" },
    });
    expect(seen.run?.site).toBeNull();
    expect(seen.run?.cleanup?.database).toBe(cleanup.database);
    expect(calls).toEqual(["select", "delete"]);
  });

  it("runs as no one where no one is paired with the door, recorded by nobody", async () => {
    const seen: { plan?: OperationContext; run?: OperationContext } = {};
    const { cleanup } = database();
    const list = await assembleOperationList({
      core: [cleanupOperation({}, seen)],
    });
    const outcome = await list.run(
      { operation: "webhooks.prune", input: {}, door: "local", caller: NO_ONE },
      deps(cleanup)
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(seen.run?.access).toMatchObject({ kind: "cleanup", by: null });
  });

  it("is refused to the deployment, which holds no stored permission, even on the deploy door it may one day use", async () => {
    // The list keeps a clean-up off the deploy door today, so the access step is asked directly.
    const answer = await accessFor(
      cleanupOperation({ doors: ["local", "deploy"] }),
      "deploy",
      DEPLOYMENT
    );
    expect(answer.kind).toBe("refused");
    expect(answer.kind === "refused" ? codeOf(answer.error) : undefined).toBe(
      "OPERATION_NEEDS_PERSON"
    );
  });

  it("hands a plan a database that only reads: a plan that deletes is refused, and nothing is deleted", async () => {
    const { calls, cleanup } = database();
    const list = await assembleOperationList({
      core: [
        cleanupOperation({
          plan: async context => {
            await context.cleanup?.database.delete("nextly_events", {
              and: [],
            });
            return { steps: [], triggers: [], target: {} };
          },
        }),
      ],
    });
    const outcome = await list.run(
      {
        operation: "webhooks.prune",
        input: {},
        door: "local",
        caller: NO_ONE,
        dryRun: true,
      },
      deps(cleanup)
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
    expect(calls).toEqual([]);
  });

  it("lets a plan read through that view, and the run write (control)", async () => {
    const seen: { plan?: OperationContext; run?: OperationContext } = {};
    const { calls, cleanup } = database();
    const list = await assembleOperationList({
      core: [cleanupOperation({}, seen)],
    });
    const dry = await list.run(
      {
        operation: "webhooks.prune",
        input: {},
        door: "local",
        caller: NO_ONE,
        dryRun: true,
      },
      deps(cleanup)
    );
    expect(dry).toMatchObject({ status: "planned", exitCode: 0 });
    expect(calls).toEqual(["select"]);
    // The plan's view is not the database itself, and its raw connection is out of reach.
    expect(seen.plan?.cleanup?.database).not.toBe(cleanup.database);
    expect(() =>
      (
        seen.plan?.cleanup?.database as unknown as { getDrizzle: () => void }
      ).getDrizzle()
    ).toThrow();
  });

  it("fails, never runs as a site's operation, where the door opened no database for it", async () => {
    const list = await assembleOperationList({ core: [cleanupOperation()] });
    const outcome = await list.run(
      { operation: "webhooks.prune", input: {}, door: "local", caller: NO_ONE },
      deps(undefined)
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
  });

  it("writes no operation-run row, a person's run included: it records its own system run", async () => {
    const world = newWorld();
    const { cleanup } = database();
    const activity = rowsKept();
    const list = await assembleOperationList({ core: [cleanupOperation()] });
    await list.run(
      {
        operation: "webhooks.prune",
        input: {},
        door: "local",
        caller: personCaller(world, ["update-webhooks"]),
      },
      deps(cleanup, activity)
    );
    expect(activity.rows).toEqual([]);
  });

  it("tells the approval rules it is a clean-up, and another write that it is not (control)", async () => {
    const world = newWorld();
    const { cleanup } = database();
    const rules = recordingRules(world);
    const list = await assembleOperationList({
      core: [cleanupOperation(), writeOperation()],
    });
    await list.run(
      { operation: "webhooks.prune", input: {}, door: "local", caller: NO_ONE },
      { ...deps(cleanup), approval: rules }
    );
    await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ["publish-posts"]),
      },
      { approval: rules, activity: rowsKept() }
    );
    expect(rules.questions.map(question => question.cleanup)).toEqual([
      true,
      false,
    ]);
  });
});
