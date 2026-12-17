/**
 * Where a built command offers `--production-database` is the approval
 * policy's own answer (`mayRefuseForProductionStamp`), never a copy of it.
 * Here the policy's answer is replaced with one keyed on the operation's ID
 * alone, which no copy of the rule could give: a command offers the flag
 * exactly where that answer says so, whatever its level or effects.
 *
 * What separates the wiring from a plausible broken one: a second test of the
 * operation's level and effects kept in the flags module, which would offer
 * the flag to the critical and destroying commands below and withhold it from
 * the plain one, whatever the policy answers.
 */
import { Command } from "commander";
import { describe, expect, it, vi } from "vitest";

import { addOperationCommands, type BuiltOperation } from "../build";

/** The operations the replaced answer says may be refused: by ID only. */
const REFUSABLE = new Set(["widgets.sync"]);

vi.mock(
  "../../../domains/agent-access/policy/policy",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../domains/agent-access/policy/policy")
    >()),
    mayRefuseForProductionStamp: (operation: { id?: string }) =>
      REFUSABLE.has(operation.id ?? ""),
  })
);

function op(
  words: string[],
  more: Partial<BuiltOperation> = {}
): BuiltOperation {
  return {
    id: words.join("."),
    version: 1,
    command: words,
    summary: `Run ${words.join(" ")}`,
    doors: ["local"],
    exitCodes: [],
    dryRun: false,
    long: false,
    ...more,
  };
}

describe("the --production-database offer", () => {
  it("follows the approval policy's answer, not the command's own level or effects", () => {
    const program = new Command()
      .name("nextly")
      .exitOverride()
      .configureOutput({ writeOut: () => {}, writeErr: () => {} });
    const operations = [
      // Critical and destroying, but the policy's answer here says no.
      op(["widgets", "purge"], { level: "critical" }),
      op(["widgets", "wipe"], {
        level: "change",
        effects: {
          destroys: true,
          idempotent: true,
          outside: false,
          spendsAi: false,
        },
      }),
      // A plain command, which the policy's answer here says yes to.
      op(["widgets", "sync"]),
    ];
    addOperationCommands(program, operations, () =>
      Promise.resolve(() => undefined)
    );
    const offers = (name: string) =>
      program.commands
        .find(command => command.name() === "widgets")
        ?.commands.find(command => command.name() === name)
        ?.options.some(option => option.long === "--production-database");
    expect({
      purge: offers("purge"),
      wipe: offers("wipe"),
      sync: offers("sync"),
    }).toEqual({ purge: false, wipe: false, sync: true });
  });
});
