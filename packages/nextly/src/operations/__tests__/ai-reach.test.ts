/**
 * Which operations can reach AI: none of the list's, but those of the plugin
 * that provides it.
 *
 * - `nextly.ai` is on no operation's handle, for every operation of core's list
 *   and a plugin's: planning or running, as a person or as schema upkeep.
 * - Who a run acts as for AI's own functions (`aiCaller`) is handed to the
 *   operations of the plugin that provides AI alone.
 * - None of core's says it spends the site's AI budget, and one that does is
 *   refused on the door outside AI apps use.
 *
 * And how a run AI's budget refused ends: refused, with 2, as a script tells a
 * used-up budget from a failure; every other error still ends it with 1.
 *
 * What separates it from a plausible broken one: a handle closed for a person's
 * run and open for upkeep's, a caller handed to any plugin's operation, and a
 * refusal told from a failure for the plan alone.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { siteRefusalExitCode } from "../../cli/door-client/site-run";
import { CliError } from "../../cli/errors/cli-error";
import type { Nextly } from "../../direct-api/nextly";
import { NextlyError } from "../../errors/nextly-error";
import { CORE_OPERATIONS } from "../core";
import type { Door, OperationAICaller, OperationContext } from "../definition";
import { assembleOperationList } from "../list";
import type { SiteHandles } from "../run/request";
import { boundedSite } from "../run/site-boundary";

import { readOperation, writeOperation } from "./fixtures";
import {
  newWorld,
  NO_ROWS,
  personCaller,
  recordingRules,
} from "./run-fixtures";

const AI_PLUGIN = "@test/ai";
const PERSON = { kind: "person", person: { id: "p1", name: "Ada" } } as const;
const UPKEEP = { kind: "maintenance", reason: "test", by: null } as const;

describe("nextly.ai on an operation's handle", () => {
  const run = vi.fn();
  const nextly = { ai: { run }, find: vi.fn() } as unknown as Nextly;

  it.each(CORE_OPERATIONS.map(op => [op.id, op] as const))(
    "is refused to %s, whichever way it runs",
    (_id, op) => {
      const access = op.permission.kind === "maintenance" ? UPKEEP : PERSON;
      for (const phase of ["plan", "run"] as const) {
        const { site } = boundedSite({ nextly }, { phase, access });
        expect(() => site.nextly.ai).toThrowError(
          expect.objectContaining({ code: "FORBIDDEN" }) as Error
        );
      }
      expect(run).not.toHaveBeenCalled();
    }
  );

  it("is what the refusal is about: the same handle answers what it is open for (control)", () => {
    const { site } = boundedSite({ nextly }, { phase: "run", access: PERSON });
    expect(() => site.nextly.find).not.toThrow();
  });

  it("goes with no mark that any of core's spends the AI budget", () => {
    expect(
      CORE_OPERATIONS.filter(op => op.effects.spendsAi).map(op => op.id)
    ).toEqual([]);
  });
});

/** A door that names the person to the AI plugin's operations alone, as the real ones do. */
const door = (): SiteHandles => ({
  forAccess: () => ({ nextly: {} as unknown as Nextly }),
  aiCallerFor: (source, person) =>
    source.kind === "plugin" && source.name === AI_PLUGIN
      ? {
          identity: () => Promise.resolve({ user: { id: person.id } }),
          agent: null,
        }
      : undefined,
});

/** What each of `sources`' one operation was handed as its AI caller, planning and running. */
async function handed(sources: readonly string[]) {
  const world = newWorld();
  const seen: Record<string, (OperationAICaller | undefined)[]> = {};
  const list = await assembleOperationList({
    core: [],
    plugins: sources.map((name, at) => {
      const kept = (seen[name] = [] as (OperationAICaller | undefined)[]);
      const keep = (context: OperationContext) => {
        kept.push(context.aiCaller);
      };
      const op = writeOperation({
        id: `things${at}.publish`,
        command: [`things${at}`, "publish"],
        source: { kind: "plugin", name },
        input: z.object({}),
        examples: [{ summary: "One", input: {} }],
        plan: context => {
          keep(context);
          return Promise.resolve({ steps: [], triggers: [], target: {} });
        },
        run: context => {
          keep(context);
          return Promise.resolve({ id: "1" });
        },
      });
      return {
        name,
        operations: [op],
        owns: { collections: [], permissions: ["publish-posts"] },
      };
    }),
  });
  for (const at of sources.keys()) {
    const outcome = await list.run(
      {
        operation: `things${at}.publish`,
        input: {},
        door: "local",
        caller: personCaller(world, ["publish-posts", "use-ai"]),
      },
      { activity: NO_ROWS, approval: recordingRules(world), site: door() }
    );
    expect(outcome.status).toBe("done");
  }
  return seen;
}

describe("an operation that spends the AI budget", () => {
  const spends = (doors: readonly Door[], chatExposed: boolean) =>
    assembleOperationList({
      core: [
        writeOperation({
          doors,
          chatExposed,
          effects: {
            destroys: false,
            idempotent: false,
            outside: true,
            spendsAi: true,
          },
        }),
      ],
    });

  it("can't be on the door outside AI apps use, marked for them or not", async () => {
    for (const chatExposed of [true, false]) {
      await expect(
        spends(["local", "site", "chat"], chatExposed)
      ).rejects.toMatchObject({
        publicMessage: expect.stringContaining(
          "it spends the site's AI budget and is open to chat apps"
        ) as string,
      });
    }
    const { operations } = await spends(["local", "site"], false);
    expect(operations).toHaveLength(1);
  });
});

describe("who a run acts as, for AI", () => {
  it("is handed to the AI plugin's operation, planning and running, and to no other plugin's", async () => {
    const seen = await handed([AI_PLUGIN, "@test/other"]);
    expect(seen["@test/other"]).toEqual([undefined, undefined]);
    const [planning, running] = seen[AI_PLUGIN] ?? [];
    for (const caller of [planning, running]) {
      expect(await caller?.holds("use-ai")).toBe(true);
      expect(await caller?.holds("run-bulk-ai-jobs")).toBe(false);
      expect(await caller?.identity()).toMatchObject({
        user: { id: expect.any(String) as string },
      });
    }
  });
});

describe("an operation's plan", () => {
  /** What the plan was told, and whether the rules were asked, for a run or a dry run of one that refuses its own run. */
  async function planned(dryRun: boolean) {
    const world = newWorld();
    const told: (boolean | undefined)[] = [];
    const rules = recordingRules(world);
    const decide = vi.fn(rules.decide.bind(rules));
    const list = await assembleOperationList({
      core: [
        writeOperation({
          plan: context => {
            told.push(context.dryRun);
            return context.dryRun === true
              ? Promise.resolve({ steps: ["Go"], triggers: [], target: {} })
              : Promise.reject(NextlyError.invalidInput({ message: "Agree." }));
          },
        }),
        readOperation(),
      ],
    });
    const { status } = await list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ["publish-posts"]),
        ...(dryRun ? { dryRun } : {}),
      },
      { activity: NO_ROWS, approval: { decide }, site: door() }
    );
    return { status, told, asked: decide.mock.calls.length };
  }

  it("is told that only it is asked for, so one that refuses the run does so before the rules let it go ahead", async () => {
    expect(await planned(true)).toEqual({
      status: "planned",
      told: [true],
      asked: 1,
    });
    expect(await planned(false)).toEqual({
      status: "failed",
      told: [undefined],
      asked: 0,
    });
  });
});

describe("a run AI's budget refused", () => {
  const refusal = (code: string) =>
    new NextlyError({ code, statusCode: 429, publicMessage: "No room." });

  /** How a run ends whose code throws `error` at `phase`. */
  async function endingOf(error: Error, phase: "plan" | "run") {
    const world = newWorld();
    const stops = () => Promise.reject(error);
    const list = await assembleOperationList({
      core: [writeOperation({ [phase]: stops }), readOperation()],
    });
    return list.run(
      {
        operation: "posts.publish",
        input: { id: "128" },
        door: "local",
        caller: personCaller(world, ["publish-posts"]),
      },
      { activity: NO_ROWS, approval: recordingRules(world), site: door() }
    );
  }

  it.each(["plan", "run"] as const)(
    "ends refused with 2 when its %s found no room, and failed with 1 for any other error",
    async phase => {
      for (const code of ["AI_BUDGET_USED_UP", "AI_MODEL_NOT_PRICED"]) {
        const error = refusal(code);
        expect(await endingOf(error, phase)).toMatchObject({
          status: "refused",
          exitCode: 2,
          error,
        });
      }
      expect(
        await endingOf(refusal("AI_PROVIDER_FAILED"), phase)
      ).toMatchObject({ status: "failed", exitCode: 1 });
    }
  );

  it("ends with the same code on a saved site", () => {
    const parts = { what: "No room.", why: "", next: "" };
    expect(siteRefusalExitCode(new CliError("AI_BUDGET_USED_UP", parts))).toBe(
      2
    );
    expect(siteRefusalExitCode(new CliError("AI_PROVIDER_FAILED", parts))).toBe(
      1
    );
  });
});
