/**
 * One CLI run, from its arguments: the program, which reads the mode and its
 * environment files just before a command's action, and loads that command's
 * work after them.
 *
 * The entry point is this and nothing else, so a test that drives a command
 * through `runCli` takes the same path a shell does.
 *
 * @module cli/run
 */

import { CommanderError, type Command } from "commander";

import { loadProgramEnvironment } from "./environment";
import { refusalStatus, runRefusal } from "./errors/run-refusal";
import { createProgram } from "./program";
import {
  answerCompletionRequest,
  isCompletionRequest,
} from "./render/completion-hook";
import { isBareRun } from "./render/overview";
import { CommandRunUsage } from "./usage-data/run";

/** What a caller other than the entry point adds to a run. */
export interface RunCliOptions {
  /**
   * Adds commands to the program before it parses, as a test's own entry
   * point does to run commands the CLI does not have (one that ends with a
   * given exit code, a plugin's) through the run's one path.
   */
  extend?: (program: Command) => void;
}

/**
 * Runs the CLI for `argv` (`process.argv` from the entry point).
 *
 * The program declares every command without loading its work. The mode and
 * the environment files are read in its `preAction` hook (`beforeAction`),
 * which only a command's action reaches, and before that command's work is
 * imported: that code may read `process.env` as it loads, and a configuration
 * it evaluates must see the run's mode as `NODE_ENV`. `--help` and `--version`
 * read neither, and nor does an unknown command, unless usage data would be
 * sent for it: then the files are read for the project's own "off" first. The
 * error reporting is imported only for a run that fails.
 */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {}
): Promise<void> {
  // The run's usage data: one `command_run`, whichever way the run ends.
  const usage = new CommandRunUsage(argv);
  const program = createProgram({
    beforeAction: loadProgramEnvironment,
    onAction: (thisProgram, action) =>
      usage.actionStarting(thisProgram, action),
  });
  options.extend?.(program);
  // A shell's completion request, sent on each Tab press by the script `nextly completion` prints:
  // answered from the program's own declarations before anything else runs, so it reads no
  // environment file or project configuration, sends no usage data and prints no first line.
  if (isCompletionRequest(argv)) return answerCompletionRequest(argv, program);
  usage.throwRefusals(program);

  try {
    // `nextly` with nothing after it shows the project, its target and the command groups
    // (`render/overview.ts`), with the environment files read for the target, and sends no usage
    // data, as a help screen sends none.
    if (isBareRun(argv)) {
      loadProgramEnvironment(program);
      const { showOverview } = await import("./render/overview");
      await showOverview(process.cwd());
      return;
    }
    await program.parseAsync([...argv]);
  } catch (error) {
    // Commander's help and version answers, and its refusals of the words typed, come back here
    // already printed, with its help hint: the run ends with Commander's own exit code.
    if (error instanceof CommanderError) {
      await usage.end(error.exitCode, error);
      process.exit(error.exitCode);
    }

    // Anything else is printed in the error shape, with the run's `--verbose`, which records its
    // stable code for the run's usage data.
    const { reportCliError } = await import("./errors/index");
    const globals = program.opts<{ verbose?: boolean }>();
    reportCliError(error, { verbose: globals.verbose === true });

    // A refusal of the run itself (database settings that name two databases, refused as the
    // first line names the database) ends it with its own status, as it does from inside a command.
    const exitCode = runRefusal() === undefined ? 1 : refusalStatus();
    await usage.end(exitCode, error);
    process.exit(exitCode);
  }
  // The run ended on its own: with the code a command set, or 0.
  await usage.end(Number(process.exitCode ?? 0));
}
