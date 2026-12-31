/**
 * Which of core's operations may be a tool of an agent's, over the whole list.
 *
 * An operation is one only while it is marked for agents, which takes the chat
 * door. The two kinds that run without access checks, upkeep of the database
 * (`maintenance`) and work on the project's files (`project`), are never
 * marked, and a declaration of one that were would stop the list from being
 * assembled, so no change of a mark alone can make one a tool.
 */
import { describe, expect, it } from "vitest";

import { CORE_OPERATIONS } from "../core";
import type { OperationDefinition } from "../definition";
import {
  operationListProblems,
  OPERATIONS_WITHOUT_PERMISSION,
} from "../start-up-checks";

import { readOperation } from "./fixtures";

const OPERATIONS: readonly OperationDefinition[] = CORE_OPERATIONS;

const UNCHECKED = OPERATIONS.filter(
  ({ permission }) =>
    permission.kind === "maintenance" || permission.kind === "project"
);

describe("the operations an agent can be served", () => {
  it("holds each one marked for agents to a check of what the person may do", () => {
    const marked = OPERATIONS.filter(op => op.chatExposed === true);
    // The control: the reads of content, media and review state are marked.
    expect(marked.map(op => op.id)).toEqual(
      expect.arrayContaining([
        "content.get",
        "content.list",
        "media.list",
        "workflows.get",
        "workflows.status",
        "workflows.waiting",
      ])
    );
    expect(marked.filter(op => UNCHECKED.includes(op))).toEqual([]);
  });

  it("has only core's fixed set of operations that run without access checks", () => {
    expect(
      UNCHECKED.filter(
        op => !Object.hasOwn(OPERATIONS_WITHOUT_PERMISSION, op.id)
      )
    ).toEqual([]);
    // The controls: some are in the list, and the set holds both kinds.
    expect(UNCHECKED.length).toBeGreaterThan(0);
    expect(new Set(Object.values(OPERATIONS_WITHOUT_PERMISSION))).toEqual(
      new Set(["maintenance", "project"])
    );
  });

  // The whole set, one not yet in the list as it could be declared.
  it.each(
    Object.entries(OPERATIONS_WITHOUT_PERMISSION).map(
      ([id, kind]) =>
        [
          id,
          OPERATIONS.find(op => op.id === id) ??
            readOperation({
              id,
              command: id.split("."),
              doors: ["local"],
              permission: { kind, reason: "Runs without access checks." },
            }),
        ] as const
    )
  )("never lets %s be marked, on the chat door or off it", async (id, op) => {
    const problemsOf = (change: Partial<OperationDefinition>) =>
      operationListProblems([
        { source: { kind: "core" }, operations: [{ ...op, ...change }] },
      ]);
    const { kind } = op.permission;
    expect(await problemsOf({ chatExposed: true })).toEqual([
      `Operation "${id}" from core: it is marked as seen by chat apps but does not run on the chat door`,
    ]);
    expect(
      await problemsOf({ chatExposed: true, doors: [...op.doors, "chat"] })
    ).toEqual([
      expect.stringMatching(
        new RegExp(`a ${kind} operation runs only on .*, not chat$`)
      ),
    ]);
    // The control: as it is declared, nothing is wrong with it.
    expect(await problemsOf({})).toEqual([]);
  });
});
