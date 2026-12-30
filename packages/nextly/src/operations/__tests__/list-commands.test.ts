/**
 * Every operation that answers a page of a list is run by a command that
 * lists, so its flags and its page come with it, whatever its last word is.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  addOperationFlags,
  type FlaggedOperation,
} from "../../cli/render/flags";
import { CORE_OPERATIONS } from "../core";
import { LIST_PAGE_META } from "../core/list-page";
import { commandLists } from "../list-commands";

const pages = CORE_OPERATIONS.filter(
  ({ output }) =>
    output instanceof z.ZodObject && output.shape.meta === LIST_PAGE_META
);

const SHARED = ["--fields", "--limit", "--after", "--all"];

function byId(id: string) {
  const found = CORE_OPERATIONS.find(operation => operation.id === id);
  if (found === undefined) throw new Error(`no operation ${id}`);
  return found;
}

/** The flags every list shares that `operation`'s command offers. */
function sharedFlagsOf(operation: FlaggedOperation): (string | undefined)[] {
  const command = new Command();
  addOperationFlags(command, operation);
  return command.options
    .map(({ long }) => long)
    .filter(long => long !== undefined && SHARED.includes(long));
}

describe("commandLists", () => {
  it("is asked of more than one list", () => {
    expect(pages.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["content.list", "workflows.waiting"])
    );
  });

  it.each(pages.map(operation => [operation.command.join(" "), operation]))(
    "%s lists, and offers the flags of a list its input takes",
    (_, operation) => {
      expect(commandLists(operation.command)).toBe(true);
      const { input } = operation;
      const taken =
        input instanceof z.ZodObject ? Object.keys(input.shape) : [];
      expect(taken).toEqual(expect.arrayContaining(["limit", "after"]));
      expect(sharedFlagsOf(operation)).toEqual(
        SHARED.filter(flag => taken.includes(flag.slice(2)))
      );
    }
  );

  it("offers no flag the input refuses", () => {
    expect(sharedFlagsOf(byId("workflows.waiting"))).toEqual([
      "--limit",
      "--after",
    ]);
    expect(sharedFlagsOf(byId("workflows.get"))).toEqual([]);
  });

  it("offers them all where the input doesn't say what it takes", () => {
    const input = z.record(z.string(), z.unknown());
    expect(sharedFlagsOf({ ...byId("workflows.waiting"), input })).toEqual(
      SHARED
    );
  });

  it("is false for a command that shows one thing", () => {
    expect(commandLists(["workflows", "get"])).toBe(false);
    expect(commandLists([])).toBe(false);
  });
});
