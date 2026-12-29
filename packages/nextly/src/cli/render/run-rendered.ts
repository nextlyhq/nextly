/**
 * Runs an operation's command and lays out what it says, in the mode the run asked for.
 *
 * Standard output that is read by a program or kept in a file holds the command's result alone, in
 * both modes. Everything the run prints on its way (progress, the lines a site logs as it starts,
 * `console.log`, notices) is sent to standard error while it runs, and a program it starts is
 * handed standard error for its output too (`childStdio`). Text on a terminal is left as it is
 * printed: a person reads both there, and a question, asked only at a terminal, stays on the stream
 * the person sees.
 *
 * Under `--json` the result is exactly one document, so a script or an agent can parse it whole. A
 * run that throws still ends with one document, not ok, with the error in the CLI's error shape. So
 * does a run that ends the process before its document (an interrupt ends with 130 through
 * `process.exit`): its exit code goes in the document, written as the process ends. As text, the
 * command renders its own outcome once the run is over.
 *
 * @module cli/render/run-rendered
 * @experimental
 */
import type { StdioOptions } from "node:child_process";
import { writeSync } from "node:fs";

import type { OperationDefinition } from "../../operations/definition";
import {
  endsRunWhenAlone,
  nothingElseHandlesInterrupt,
} from "../usage-data/interrupt";

import { documentOf, type RunOutcome } from "./json-document";
import type { OutputMode } from "./output-mode";

export type { RunOutcome } from "./json-document";

/** What a run is handed: its mode, and the standard streams to give a program it starts. */
export interface RunIo {
  mode: OutputMode;
  childStdio: StdioOptions;
}

/**
 * Whether standard output is kept for the result alone: always under `--json`, and as text wherever
 * it is no terminal.
 */
function resultAlone(mode: OutputMode): boolean {
  return mode === "json" || process.stdout.isTTY !== true;
}

/**
 * The standard streams for a program a run starts (a package manager, a build): where standard
 * output is the result's alone, the program's goes to standard error (file descriptor 2), where it
 * cannot break it; otherwise it shares the terminal.
 */
export function childStdio(mode: OutputMode): StdioOptions {
  return resultAlone(mode) ? ["inherit", 2, 2] : "inherit";
}

/** A write to standard output, made to standard error instead. */
function toStandardError(...args: unknown[]): boolean {
  const written: unknown = Reflect.apply(
    process.stderr.write,
    process.stderr,
    args
  );
  return written === true;
}

/**
 * `work`, with every write to standard output sent to standard error, and standard output put back
 * however `work` ends: left rerouted, a later run's document would go to standard error.
 */
async function withStandardOutputOnStandardError<T>(
  work: () => Promise<T>
): Promise<T> {
  const write = process.stdout.write;
  process.stdout.write = toStandardError;
  try {
    return await work();
  } finally {
    process.stdout.write = write;
  }
}

/**
 * `work` done before a run in `mode` starts, for it: what it prints goes where the run's own
 * printing will, so loading what a command is made from can't break the one document either.
 */
export function printingAsRun<T>(
  mode: OutputMode,
  work: () => Promise<T>
): Promise<T> {
  return mode === "json" ? withStandardOutputOnStandardError(work) : work();
}

/** The run's outcome, a thrown error read as a run that could not run (exit 1). */
async function outcomeOf<Result>(
  run: () => Promise<RunOutcome<Result>>
): Promise<RunOutcome<Result>> {
  try {
    return await run();
  } catch (error) {
    return { exitCode: 1, result: null, errors: [error] };
  }
}

/**
 * Writes `line` to standard output and returns once it is written, so a caller that exits right
 * after never cuts the document off in a pipe.
 */
function writeToStandardOutput(line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(line, error => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/**
 * `work`, with the document still written when the process ends before `work` does. Ctrl+C where
 * nothing else listens for it ends the run with 130 through `process.exit`, as the CLI's own
 * interrupt handling does, rather than killing the process with no word; where something does
 * listen (a held schema lock, which lets go and then ends the run), the ending is left to it, even
 * when it takes its own listener off before letting go. The
 * process's end writes `documentAt(code)` at once, since an exit gives a stream no later turn.
 */
async function withDocumentOnEarlyExit<T>(
  documentAt: (code: number) => string,
  work: () => Promise<T>
): Promise<T> {
  const onExit = (code: number): void => {
    writeSync(1, documentAt(code));
  };
  // Marked as ending the run only when nothing else handles Ctrl+C, as the run's usage data
  // listener is, so the two together still end it.
  const onInterrupt = endsRunWhenAlone((): void => {
    // 130 is 128 + SIGINT, the status a shell reports for a run interrupted by Ctrl+C.
    if (nothingElseHandlesInterrupt()) process.exit(130);
  });
  process.once("exit", onExit);
  // First in line, so the listeners are counted before any other runs: one that takes itself
  // off as it starts letting go (the schema lock's) is still counted, and its cleanup finishes.
  process.prependListener("SIGINT", onInterrupt);
  try {
    return await work();
  } finally {
    process.off("exit", onExit);
    process.off("SIGINT", onInterrupt);
  }
}

/**
 * Runs `run` and lays out its outcome in `mode`, answering the exit code for the caller to end
 * with. Under `--json` it writes the one document; as text it hands the outcome to `renderText`,
 * and an error `run` throws goes on to the caller, which prints it in the CLI's error shape.
 */
export async function runRendered<Result>(args: {
  operation: Pick<OperationDefinition, "id" | "version">;
  /** The command words as typed; the new ones when an old name ran. */
  command: readonly string[];
  mode: OutputMode;
  run: (io: RunIo) => Promise<RunOutcome<Result>>;
  /** The command's text output, as text only. */
  renderText: (outcome: RunOutcome<Result>) => void;
}): Promise<number> {
  const io: RunIo = { mode: args.mode, childStdio: childStdio(args.mode) };
  if (args.mode === "text") {
    const outcome = resultAlone(args.mode)
      ? await withStandardOutputOnStandardError(() => args.run(io))
      : await args.run(io);
    args.renderText(outcome);
    return outcome.exitCode;
  }
  const documentAt = (exitCode: number): string =>
    `${JSON.stringify(
      documentOf({
        operation: args.operation,
        command: args.command,
        outcome: { exitCode, result: null },
      })
    )}\n`;
  const outcome = await withDocumentOnEarlyExit(documentAt, () =>
    withStandardOutputOnStandardError(() => outcomeOf(() => args.run(io)))
  );
  const document = documentOf({
    operation: args.operation,
    command: args.command,
    outcome,
  });
  await writeToStandardOutput(`${JSON.stringify(document)}\n`);
  return outcome.exitCode;
}
