/**
 * The `review-state` permission kind: core's own reads of where documents stand in review, run as
 * whoever asks, with the workflow service deciding document by document what that caller may see
 * (`core/workflows/__tests__`).
 *
 * - Only core's own `workflows.` operations may declare it: refused when the list is assembled,
 *   and again at the access step should one reach it another way, a plugin's of that name too.
 * - Only a read may: an operation that changes something, or may once its input raises it, or runs
 *   in the background, names the permission the change needs.
 * - A person, or a key as the person it acts for, is let through with nothing asked; no one, a
 *   deployment and an asker the door could not settle are refused.
 *
 * What separates a correct kind from a plausible broken one: trust granted by the declaration
 * alone, a step taken in review coming in as a read, and a deployment, which is no one's account,
 * reading what waits for people.
 */
import { describe, expect, it, vi } from "vitest";

import { CliError } from "../../cli/errors/cli-error";
import type { Door, OperationDefinition } from "../definition";
import { assembleOperationList } from "../list";
import { accessFor } from "../run/access";
import type { RunCaller } from "../run/request";

import { readOperation, writeOperation } from "./fixtures";

const PERMISSION = {
  kind: "review-state",
  reason: "The workflow service decides what the caller may see.",
} as const;

const peek = readOperation({
  id: "workflows.peek",
  command: ["workflows", "get"],
  permission: PERMISSION,
  plan: undefined,
});

const holds = vi.fn(() => Promise.resolve(false));
const ADA: RunCaller = {
  kind: "person",
  person: { id: "ada", name: "Ada" },
  holds,
  isSuperAdmin: () => Promise.resolve(false),
};

/** Why the list refuses `op`, or undefined where it takes it. */
async function refusalOf(op: OperationDefinition): Promise<string | undefined> {
  const plugin = op.source.kind === "plugin" ? op.source.name : undefined;
  try {
    await assembleOperationList(
      plugin === undefined
        ? { core: [op] }
        : {
            core: [],
            plugins: [
              {
                name: plugin,
                operations: [op],
                owns: { collections: [], permissions: [] },
              },
            ],
          }
    );
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The code `op` is refused with at the access step, or "allowed". */
async function answerAt(
  op: OperationDefinition,
  door: Door,
  caller: RunCaller
): Promise<string | undefined> {
  const answer = await accessFor(op, door, caller);
  if (answer.kind === "allowed") return "allowed";
  return answer.error instanceof CliError ? answer.error.code : undefined;
}

describe("who may declare review-state", () => {
  it("is core's own workflows operations", async () => {
    expect(await refusalOf(peek)).toBeUndefined();
  });

  it.each([
    [
      "core's of another noun",
      { ...peek, id: "posts.peek", command: ["posts", "get"] },
    ],
    [
      "a plugin's of that name",
      {
        ...peek,
        source: { kind: "plugin", name: "@acme/plugin-flows" } as const,
      },
    ],
  ])("is not %s, at the list and at the access step", async (_which, op) => {
    expect(await refusalOf(op)).toContain(
      "reads review state as whoever asks (review-state)"
    );
    expect(await answerAt(op, "local", ADA)).toBe("OPERATION_NOT_TRUSTED");
  });

  it.each([
    ["changes something", { level: "draft" as const }],
    [
      "may once its input raises it",
      {
        raise: [
          { when: "for all", level: "change" as const, applies: () => true },
        ],
      },
    ],
    ["runs in the background", { long: true }],
  ])("is no operation that %s", async (_which, more) => {
    const write = writeOperation({
      id: "workflows.peek",
      command: ["workflows", "get"],
      permission: PERMISSION,
      level: "read",
      ...more,
    });
    expect(await refusalOf(write)).toContain(
      "an operation judged by review-state only reads"
    );
  });
});

describe("who a review-state read runs as", () => {
  it.each(["local", "site"] as const)(
    "is whoever asks on the %s door, with no permission asked",
    async door => {
      holds.mockClear();
      expect(await accessFor(peek, door, ADA)).toEqual({
        kind: "allowed",
        access: { kind: "person", person: { id: "ada", name: "Ada" } },
      });
      expect(holds).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["no one", "local", { kind: "none" }],
    ["a deployment", "deploy", { kind: "deployment", name: "ci" }],
    ["an asker the door couldn't settle", "local", { kind: "unresolved" }],
  ] satisfies [string, Door, RunCaller][])(
    "is never %s",
    async (_who, door, caller) => {
      const op = { ...peek, doors: ["local", "site", "deploy"] as Door[] };
      expect(await answerAt(op, door, caller)).toBe("OPERATION_NEEDS_PERSON");
    }
  );
});
