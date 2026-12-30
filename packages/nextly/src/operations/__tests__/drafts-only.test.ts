/**
 * An operation that saves drafts only (`savesDraftsOnly`), and a refusal an operation's own code
 * makes (`run/refusal.ts`), on the run path.
 *
 * What separates a correct hold from a plausible broken one: one that is asked for by the
 * operation's own code can be left out by it, and a refusal that ends as a failure tells a script
 * that nothing named would help.
 */
import { describe, expect, it } from "vitest";

import type { Nextly } from "../../direct-api/nextly";
import { asksToStayDraft } from "../../domains/versions/stays-draft";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationDefinition } from "../definition";
import { assembleOperationList } from "../list";
import { refusal } from "../run/refusal";
import { runOperation, type RunnableOperation } from "../run/run-operation";

import { writeOperation } from "./fixtures";
import { NO_ROWS } from "./run-fixtures";

const PLAN = { steps: ["Save it"], triggers: [], target: {} };

/** Each call the site was handed, and whether it asks the save to stay a draft. */
function siteCalls() {
  const calls: { name: string; staysDraft: boolean; args: object }[] = [];
  const call = (name: string) => (args: object) => {
    calls.push({ name, staysDraft: asksToStayDraft(args), args });
    return Promise.resolve({ items: [], item: { _rev: "2" } });
  };
  const names = [
    "find",
    "create",
    "update",
    "updateSingle",
    "delete",
    "publish",
    "createFromSource",
    "duplicate",
  ];
  const nextly = {
    ...Object.fromEntries(names.map(name => [name, call(name)])),
    media: { upload: call("media.upload") },
    versions: { restore: call("versions.restore") },
  } as unknown as Nextly;
  return { calls, nextly };
}

const PERSON = {
  kind: "person" as const,
  person: { id: "u1", name: "Ed" },
  holds: () => Promise.resolve(true),
  isSuperAdmin: () => Promise.resolve(false),
};

function run(op: OperationDefinition, nextly: Nextly, dryRun = false) {
  return runOperation(
    op as unknown as RunnableOperation,
    {
      operation: op.id,
      input: op.examples[0].input,
      door: "local",
      caller: PERSON,
      ...(dryRun ? { dryRun } : {}),
    },
    {
      approval: { decide: () => Promise.resolve({ kind: "run" }) },
      activity: NO_ROWS,
      site: { forAccess: () => ({ nextly }) },
    }
  );
}

const operation = (
  code: (nextly: Nextly) => Promise<unknown>,
  more: Partial<OperationDefinition> = {}
): OperationDefinition =>
  writeOperation({
    level: "draft",
    raise: undefined,
    savesDraftsOnly: true,
    plan: () => Promise.resolve(PLAN),
    run: async context => {
      await code(context.site?.nextly as Nextly);
      return { id: "1" } as never;
    },
    ...more,
  });

describe("an operation that saves drafts only", () => {
  it("has each of its saves held to a draft, whatever its own code asks", async () => {
    const { calls, nextly } = siteCalls();
    const outcome = await run(
      operation(async site => {
        await site.find({ collection: "posts" });
        await site.create({ collection: "posts", data: {} });
        await site.update({ collection: "posts", id: "1", data: {} });
        await site.updateSingle({ slug: "home", data: {} });
      }),
      nextly
    );
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(calls.map(({ name, staysDraft }) => [name, staysDraft])).toEqual([
      ["find", false],
      ["create", true],
      ["update", true],
      ["updateSingle", true],
    ]);
    expect(Object.keys(calls[1].args)).toEqual(["collection", "data"]);
  });

  it("writes nothing else", async () => {
    const others: ((site: Nextly) => Promise<unknown>)[] = [
      site => site.delete({ collection: "posts", id: "1" }),
      site => site.publish({ collection: "posts", id: "1" } as never),
      site => site.duplicate({ collection: "posts", id: "1" } as never),
      site => site.media.upload({} as never),
      site => site.versions.restore({} as never),
    ];
    for (const other of others) {
      const held = siteCalls();
      const outcome = await run(operation(other), held.nextly);
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(held.calls).toEqual([]);
      // The control: the same code of an operation that doesn't say so.
      const free = siteCalls();
      await run(operation(other, { savesDraftsOnly: undefined }), free.nextly);
      expect(free.calls).toHaveLength(1);
      expect(free.calls[0].staysDraft).toBe(false);
    }
  });

  it("is on the draft level, a plugin's as Nextly's own", async () => {
    const problemsOf = async (op: OperationDefinition, ofPlugin = false) => {
      const source = { kind: "plugin", name: "@test/desk" } as const;
      try {
        await assembleOperationList(
          ofPlugin
            ? {
                core: [],
                plugins: [
                  {
                    name: source.name,
                    operations: [
                      {
                        ...op,
                        source,
                        id: "desk.update",
                        command: ["desk", "update"],
                        permission: { kind: "permission", name: "update-desk" },
                      },
                    ],
                    owns: { collections: [], permissions: ["update-desk"] },
                  },
                ],
              }
            : { core: [op], plugins: [] }
        );
        return "";
      } catch (error) {
        return NextlyError.is(error)
          ? JSON.stringify(error.logContext)
          : String(error);
      }
    };
    const code = () => Promise.resolve();
    for (const ofPlugin of [false, true]) {
      expect(await problemsOf(operation(code), ofPlugin)).toBe("");
      expect(
        await problemsOf(operation(code, { level: "change" }), ofPlugin)
      ).toContain("savesDraftsOnly");
    }
  });

  it("is handed the one change of a draft, and any other operation isn't", async () => {
    for (const savesDraftsOnly of [true, undefined] as const) {
      const handed: unknown[] = [];
      const { nextly } = siteCalls();
      await run(
        operation(() => Promise.resolve(), {
          savesDraftsOnly,
          plan: context => {
            handed.push(context.drafts);
            return Promise.resolve(PLAN);
          },
          run: context => {
            handed.push(context.drafts);
            return Promise.resolve({ id: "1" } as never);
          },
        }),
        nextly
      );
      const drafts = {
        open: expect.any(Function),
        plan: expect.any(Function),
        save: expect.any(Function),
      };
      expect(handed).toEqual(
        savesDraftsOnly === true ? [drafts, drafts] : [undefined, undefined]
      );
    }
  });
});

describe("a refusal an operation's own code makes", () => {
  const stale = () =>
    NextlyError.conflict({ reason: "state", message: "Read it again." });

  it("ends the run as refused, with exit 2, from its plan and from its run", async () => {
    const { nextly } = siteCalls();
    const inPlan = operation(() => Promise.resolve(), {
      plan: () => Promise.reject(refusal(stale())),
    });
    const inRun = operation(() => Promise.reject(refusal(stale())));
    for (const outcome of [
      await run(inPlan, nextly),
      await run(inPlan, nextly, true),
      await run(inRun, nextly),
    ]) {
      expect(outcome).toMatchObject({
        status: "refused",
        exitCode: 2,
        error: { code: "CONFLICT" },
      });
      expect(outcome.plan).toBeUndefined();
    }
  });

  it("is told from the same error that is a failure", async () => {
    const { nextly } = siteCalls();
    const outcome = await run(
      operation(() => Promise.reject(stale())),
      nextly
    );
    expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
  });
});
