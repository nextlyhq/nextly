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

import type { ContentView } from "../operations/core/content/views";

import { loadProgramEnvironment } from "./environment";
import { refusalStatus, runRefusal } from "./errors/run-refusal";
import { createProgram } from "./program";
import {
  answerCompletionRequest,
  isCompletionRequest,
} from "./render/completion-hook";
import { isBareRun } from "./render/overview";
import { projectWordsTyped } from "./unknown-command-help";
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
 * read neither, and nor does an unknown command outside a project, unless
 * usage data would be sent for it: then the files are read for the project's
 * own "off" first. Inside one, a word no command has may be a collection's or
 * Single's, so the files and the configuration are read, and the program built
 * again with the project's own commands (`./project-commands`). The error
 * reporting is imported only for a run that fails.
 */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {}
): Promise<void> {
  // The run's usage data: one `command_run`, whichever way the run ends.
  const usage = new CommandRunUsage(argv);
  // Once a run: a second reading would take what the files set the first time for the process
  // environment's own, which alone may name a saved site (`fromProcessEnvironment`). The usage data
  // of refused words reads them itself (`projectOptOutsRead`), again where they were read here:
  // the run is over by then, its exit code decided, and nothing after it asks where a value came
  // from, reaches a site or opens a database.
  let environmentRead = false;
  const readEnvironment = (thisProgram: Command): void => {
    if (environmentRead) return;
    environmentRead = true;
    loadProgramEnvironment(thisProgram);
  };
  const build = (views: readonly ContentView[] = []): Command => {
    const built = createProgram({
      views,
      beforeAction: readEnvironment,
      onAction: (thisProgram, action) =>
        usage.actionStarting(thisProgram, action),
    });
    options.extend?.(built);
    return built;
  };
  let program = build();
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
      readEnvironment(program);
      const { showOverview } = await import("./render/overview");
      await showOverview(process.cwd());
      return;
    }
    // `nextly posts list`: a word core has no command for, inside a project.
    const typed = projectWordsTyped(program, argv.slice(2));
    if (typed !== undefined) {
      readEnvironment(program);
      const { withProjectCommands } = await import("./project-commands");
      program = await withProjectCommands(program, build, {
        typed,
        words: argv.slice(2),
      });
      usage.throwRefusals(program);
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
