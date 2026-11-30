/**
 * Runs an operation's command and lays out what it says, in the mode the run asked for.
 *
 * Under `--json`, standard output holds exactly one document and nothing else, so a script or an
 * agent can parse it whole. Everything the run prints on its way (progress, the logger's lines,
 * `console.log`, notices) is sent to standard error while it runs, and a program it starts is
 * handed standard error for its output too (`childStdio`). A run that throws still ends with one
 * document, not ok, with the error in the CLI's error shape. As text, the command renders its own
 * outcome and standard output is left alone.
 *
 * @module cli/render/run-rendered
 * @experimental
 */
import type { StdioOptions } from "node:child_process";

import type { OperationDefinition } from "../../operations/definition";

import { documentOf, type RunOutcome } from "./json-document";
import type { OutputMode } from "./output-mode";

export type { RunOutcome } from "./json-document";

/** What a run is handed: its mode, and the standard streams to give a program it starts. */
export interface RunIo {
  mode: OutputMode;
  childStdio: StdioOptions;
}

/**
 * The standard streams for a program a run starts (a package manager, a build): under `--json` its
 * standard output goes to standard error (file descriptor 2), where it cannot break the document;
 * as text it shares the terminal.
 */
export function childStdio(mode: OutputMode): StdioOptions {
  return mode === "json" ? ["inherit", 2, 2] : "inherit";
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
    const outcome = await args.run(io);
    args.renderText(outcome);
    return outcome.exitCode;
  }
  const outcome = await withStandardOutputOnStandardError(() =>
    outcomeOf(() => args.run(io))
  );
  const document = documentOf({
    operation: args.operation,
    command: args.command,
    outcome,
  });
  await writeToStandardOutput(`${JSON.stringify(document)}\n`);
  return outcome.exitCode;
}
