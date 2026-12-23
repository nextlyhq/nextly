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

/** What a command's text may need of the run as it was typed. */
export interface TextRun {
  /**
   * The words that run the command again as it was typed: its command words (the new ones when
   * an old name ran), then each option given on the command line but `--after`, so a next page
   * keeps the site, page size, fields and language it was asked for.
   */
  again: readonly string[];
}

/** A value as a shell reads it back: as it is where it holds no character a shell treats apart. */
function shellWord(value: string): string {
  return /^[\w.,:/=@%+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Each option given on the command line to `command` or a command above it (`--site` is the
 * program's), as typed again, leaving out `--after`: the next page brings its own cursor. Options
 * from the environment or a default are left out, since running the command again finds them
 * the same way.
 */
function optionsGiven(command: Command): string[] {
  const words: string[] = [];
  for (let at: Command | null = command; at !== null; at = at.parent) {
    const own: string[] = [];
    for (const option of at.options) {
      const key = option.attributeName();
      if (option.long === undefined || option.long === "--after") continue;
      if (at.getOptionValueSource(key) !== "cli") continue;
      const value: unknown = at.getOptionValue(key);
      if (typeof value === "boolean") own.push(option.long);
      else if (typeof value === "string" || typeof value === "number") {
        own.push(option.long, shellWord(String(value)));
      }
    }
    words.unshift(...own);
  }
  return words;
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
  text: (
    outcome: RunOutcome<Result>,
    style: TextStyle,
    run: TextRun
  ) => readonly string[];
  terminal?: TerminalFacts;
}): Promise<number> {
  const terminal = args.terminal ?? thisTerminal();
  const style: TextStyle = {
    color: textInColor(terminal, terminal.colorSupported),
  };
  const textRun: TextRun = {
    again: [...args.operation.command, ...optionsGiven(args.command)],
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
      const lines = args.text(outcome, style, textRun);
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
 * the next page (`listText`), named as the run was typed. A run with no result or no page writes
 * no list.
 */
export function listOutcomeText(
  columns: readonly string[]
): (
  outcome: RunOutcome<ListResult>,
  style: TextStyle,
  run: TextRun
) => string[] {
  return (outcome, style, run) =>
    outcome.result === null || outcome.page === undefined
      ? []
      : listText({
          items: outcome.result.items,
          columns,
          page: outcome.page,
          command: run.again,
          color: style.color,
        });
}
