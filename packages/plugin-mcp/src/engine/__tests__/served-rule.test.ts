/**
 * Which operations a door serves is core's one rule, `servedOnDoor` from `nextly/agent-tools`: the
 * rule `nextly agents setup` also reads to write the coding tools' rules for this machine's door.
 * The tool set asks it once for each operation, with the door it builds, and serves exactly the
 * operations it answers yes for.
 *
 * What separates a tool set on the one rule from one keeping a copy: a copy never asks, and serves
 * by its own answer, so the rule's answer doesn't reach the tools.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Door } from "../operation";
import { toolSetWithTable } from "../tool-set";

import { FIXTURE_OPERATIONS, FIXTURE_TABLE, fixtureSource } from "./fixtures";

/** Each question the tool set asks the rule, and, where a test sets one, the answer given in its place. */
const rule = vi.hoisted(() => ({
  asked: [] as { operation: unknown; door: string }[],
  answer: undefined as ((operation: unknown) => boolean) | undefined,
}));

vi.mock("nextly/agent-tools", async original => {
  const real = await original<typeof import("nextly/agent-tools")>();
  return {
    ...real,
    servedOnDoor: (
      operation: Parameters<typeof real.servedOnDoor>[0],
      door: string
    ) => {
      rule.asked.push({ operation, door });
      return rule.answer === undefined
        ? real.servedOnDoor(operation, door)
        : rule.answer(operation);
    },
  };
});

beforeEach(() => {
  rule.asked = [];
  rule.answer = undefined;
});

/** The names of the tools `door` serves from the fixture operations. */
function toolsOn(door: Door): string[] {
  return toolSetWithTable(fixtureSource(), { door }, FIXTURE_TABLE).tools.map(
    tool => tool.name
  );
}

describe("the operations a door serves", () => {
  it("are asked of core's rule, once for each operation, with the door", () => {
    toolsOn("chat");

    expect(rule.asked).toHaveLength(FIXTURE_OPERATIONS.length);
    rule.asked.forEach((each, i) => {
      expect(each.operation).toBe(FIXTURE_OPERATIONS[i]);
      expect(each.door).toBe("chat");
    });
  });

  it("are exactly the ones the rule answers yes for", () => {
    // Marked for agents but not on the chat door, so the rule itself doesn't serve it there.
    const localOnly = FIXTURE_OPERATIONS.find(
      operation => operation.id === "local.only"
    );
    expect(localOnly).toBeDefined();
    rule.answer = operation => operation === localOnly;

    expect(toolsOn("chat")).toEqual(["get_local_only"]);
  });
});
