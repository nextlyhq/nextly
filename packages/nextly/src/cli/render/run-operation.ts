/**
 * Runs a built command's operation and writes what it says, in the run's mode: the one JSON
 * document under `--json` or `NEXTLY_OUTPUT=json` (`runRendered`), text otherwise. Text is in color
 * only on a terminal that takes it (`textInColor`), so a pipe, a log or a script reads the words
 * alone, with no escape codes; a list says how many of how many and how to get the next page
 * (`listText`).
 *
 * What runs the operation (validation, the acting person, the plan and the approval rules) is the
 * run path's; this module only decides how its outcome is written.
 *
 * @module cli/render/run-operation
 * @experimental
 */
import type { Command } from "commander";
import pc from "picocolors";

import type { OperationDefinition } from "../../operations/definition";

import type { RunOutcome } from "./json-document";
import { listText } from "./list-text";
import { outputModeOf } from "./output-mode";
import { runRendered, type RunIo } from "./run-rendered";
import { textInColor, type RunConditions } from "./terminal";

/** How a command's text is written: in color or plain. */
export interface TextStyle {
  color: boolean;
}

/** What decides a run's text style: standard output's own facts, unless a caller hands them over. */
export interface TerminalFacts extends Pick<RunConditions, "stdoutIsTerminal"> {
  /** Whether the terminal takes color, as the color library reads it (`NO_COLOR` included). */
  colorSupported: boolean;
}

/** This process's standard output, as it is now. */
function thisTerminal(): TerminalFacts {
  return {
    stdoutIsTerminal: process.stdout.isTTY === true,
    colorSupported: pc.isColorSupported,
  };
}

/**
 * Runs `run` for the built command `command` of `operation` and writes its outcome, answering the
 * exit code to end with. Text is what `text` makes of the outcome, one line each.
 */
export async function runOperationCommand<Result>(args: {
  operation: Pick<OperationDefinition, "id" | "version" | "command">;
  /** The command Commander parsed, carrying the options given, global ones included. */
  command: Command;
  run: (io: RunIo) => Promise<RunOutcome<Result>>;
  text: (outcome: RunOutcome<Result>, style: TextStyle) => readonly string[];
  terminal?: TerminalFacts;
}): Promise<number> {
  const terminal = args.terminal ?? thisTerminal();
  const style: TextStyle = {
    color: textInColor(terminal, terminal.colorSupported),
  };
  return runRendered({
    operation: args.operation,
    // The command's words, the new ones when an old name ran.
    command: args.operation.command,
    mode: outputModeOf(
      args.command.optsWithGlobals<{ json?: boolean }>(),
      process.env
    ),
    run: args.run,
    renderText: outcome => {
      const lines = args.text(outcome, style);
      if (lines.length > 0) process.stdout.write(`${lines.join("\n")}\n`);
    },
  });
}

/** What a list operation returns: its items, one record each. */
export interface ListResult {
  items: readonly Readonly<Record<string, unknown>>[];
}

/**
 * The text of a list operation's outcome: its items as a table of `columns`, then the count and
 * the next page (`listText`). A run with no result or no page writes no list.
 */
export function listOutcomeText(
  operation: Pick<OperationDefinition, "command">,
  columns: readonly string[]
): (outcome: RunOutcome<ListResult>, style: TextStyle) => string[] {
  return (outcome, style) =>
    outcome.result === null || outcome.page === undefined
      ? []
      : listText({
          items: outcome.result.items,
          columns,
          page: outcome.page,
          command: operation.command,
          color: style.color,
        });
}
