/**
 * Every operation that answers a page of a list is run by a command that
 * lists, so its flags and its page come with it, whatever its last word is.
 */
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { addOperationFlags } from "../../cli/render/flags";
import { CORE_OPERATIONS } from "../core";
import { LIST_PAGE_META } from "../core/list-page";
import { commandLists } from "../list-commands";

const pages = CORE_OPERATIONS.filter(
  ({ output }) =>
    output instanceof z.ZodObject && output.shape.meta === LIST_PAGE_META
);

describe("commandLists", () => {
  it("is asked of more than one list", () => {
    expect(pages.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["content.list", "workflows.waiting"])
    );
  });

  it.each(pages.map(operation => [operation.command.join(" "), operation]))(
    "%s lists, and takes a list's flags",
    (_, operation) => {
      expect(commandLists(operation.command)).toBe(true);
      const command = new Command();
      addOperationFlags(command, operation);
      expect(command.options.map(({ long }) => long)).toEqual(
        expect.arrayContaining(["--fields", "--limit", "--after", "--all"])
      );
    }
  );

  it("is false for a command that shows one thing", () => {
    expect(commandLists(["workflows", "get"])).toBe(false);
    expect(commandLists([])).toBe(false);
  });
});
