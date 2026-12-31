/**
 * The built program against the rename table, row by row, for the commands core's list holds: each
 * new name is a command that runs its operation, and each old name runs that same operation,
 * hidden from help. And every code a core operation may end with is in its declaration: a built
 * command ends only through the run path, whose codes are the run statuses' and Ctrl+C's.
 *
 * What would separate a correct program from a plausible broken one: an old name that is its own
 * command (a copy that can drift) rather than the new one's operation; an old name shown in help;
 * a new name left registered by hand beside the list's; a code the runner can end with that no
 * declaration names.
 */
import type { Command } from "commander";
import { describe, expect, it } from "vitest";

import { createProgram } from "../../../cli/program";
import { builtOperationOf } from "../../../cli/render/build";
import { SHARED_EXIT_CODES } from "../../definition";
import { RUN_EXIT_CODES } from "../../run/request";
import { CORE_OPERATIONS } from "../index";

/** Each row: today's words, the words it becomes, and the operation both run. */
const RENAME_TABLE: readonly {
  today: string;
  becomes: string;
  operation: string;
}[] = [
  // New commands: their names are the ones they start with.
  { today: "commands", becomes: "commands", operation: "commands.list" },
  { today: "info", becomes: "info", operation: "info" },
  { today: "completion", becomes: "completion", operation: "completion" },
  ...["add", "list", "remove"].map(verb => ({
    today: `sites ${verb}`,
    becomes: `sites ${verb}`,
    operation: `sites.${verb}`,
  })),
  ...["status", "enable", "disable", "reset"].map(verb => ({
    today: `telemetry ${verb}`,
    becomes: `telemetry ${verb}`,
    operation: `telemetry.${verb}`,
  })),
  // New with the operation list: each is its own name, with no older one to answer to.
  ...["list", "get", "cancel", "resume"].map(verb => ({
    today: `jobs ${verb}`,
    becomes: `jobs ${verb}`,
    operation: `jobs.${verb}`,
  })),
  // New with the operation list, on a site's door alone: no older name to answer to.
  ...["list", "get", "reject"].map(verb => ({
    today: `approvals ${verb}`,
    becomes: `approvals ${verb}`,
    operation: `approvals.${verb}`,
  })),
  // New with the operation list, on a site's door alone: an agent asks for a
  // key, so it has no older name to answer to.
  {
    today: "api-keys request",
    becomes: "api-keys request",
    operation: "api-keys.request",
  },
  // New with the list, so its name today is the name it keeps.
  {
    today: "plugins search",
    becomes: "plugins search",
    operation: "plugins.search",
  },
  // Kept under the names they have today, now run from the list.
  ...["list", "info"].map(verb => ({
    today: `plugins ${verb}`,
    becomes: `plugins ${verb}`,
    operation: `plugins.${verb}`,
  })),
  // New with the operation list, beside the media upkeep commands registered by hand: each is
  // its own name, with no older one to answer to.
  ...["list", "get", "upload", "delete"].map(verb => ({
    today: `media ${verb}`,
    becomes: `media ${verb}`,
    operation: `media.${verb}`,
  })),
  { today: "upgrade", becomes: "upgrade", operation: "upgrade" },
  // New with the list, with no older name to answer to.
  ...["list", "get", "describe", "create", "update"].map(verb => ({
    today: `content ${verb}`,
    becomes: `content ${verb}`,
    operation: `content.${verb}`,
  })),
  ...["get", "status", "waiting"].map(verb => ({
    today: `workflows ${verb}`,
    becomes: `workflows ${verb}`,
    operation: `workflows.${verb}`,
  })),
];

/** The command `words` names under `program`, by name only, never by an alias. */
function commandAt(program: Command, words: string): Command | undefined {
  let at: Command | undefined = program;
  for (const word of words.split(" ")) {
    at = at?.commands.find(child => child.name() === word);
  }
  return at;
}

/** Whether `command` and every group above it is hidden from help. */
function hiddenFromHelp(command: Command): boolean {
  const parent = command.parent;
  if (parent === null) return false;
  const shown = parent.createHelp().visibleCommands(parent).includes(command);
  return !shown;
}

const program = createProgram();

describe("the rename table, row by row", () => {
  it.each(RENAME_TABLE)(
    "$today becomes $becomes",
    ({ today, becomes, operation }) => {
      const now = commandAt(program, becomes);
      expect(now, `nextly ${becomes}`).toBeDefined();
      if (now === undefined) return;
      expect(builtOperationOf(now)?.id).toBe(operation);
      expect(builtOperationOf(now)?.command.join(" ")).toBe(becomes);
      expect(hiddenFromHelp(now)).toBe(false);
      if (today === becomes) return;
      const old = commandAt(program, today);
      expect(old, `nextly ${today}`).toBeDefined();
      if (old === undefined) return;
      // The same operation, so the old name can't run anything the new one does not.
      expect(builtOperationOf(old)).toBe(builtOperationOf(now));
      expect(hiddenFromHelp(old)).toBe(true);
    }
  );

  it("names every core operation, so a renamed one can't leave the table", () => {
    expect(RENAME_TABLE.map(row => row.operation).sort()).toEqual(
      CORE_OPERATIONS.map(op => op.id).sort()
    );
  });
});

describe("the codes a core operation may end with", () => {
  // A built command ends through the run path alone: a run status's code, or 130 on Ctrl+C.
  const ENDS_WITH = [...new Set([...Object.values(RUN_EXIT_CODES), 130])];

  it.each(CORE_OPERATIONS.map(op => [op.id, op] as const))(
    "%s declares each, shared or its own",
    (_id, op) => {
      const declared = new Set([
        ...Object.keys(SHARED_EXIT_CODES).map(Number),
        ...op.exitCodes.map(code => code.code),
      ]);
      expect(ENDS_WITH.filter(code => !declared.has(code))).toEqual([]);
    }
  );
});
